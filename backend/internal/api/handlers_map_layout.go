package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// maxMapLayoutBytes caps an arrangement. A thousand boxes placed by hand is
// about 60 KiB; the cap leaves room for that several times over.
const maxMapLayoutBytes = 512 << 10

// Every canvas's arrangement is one document per account: the server map's
// at its top, as it always was, and each other board's under `boards` by
// name (the databases map's under `boards.databases`). `?board=` names the
// part a write replaces, `server` for the top, so a canvas sends only its
// own part and two canvases open side by side never write back the other's
// from what they read when they opened.
const mapServerBoard = "server"

// mapBoardName is a board the page may name. The server keeps no list of
// them: a new canvas needs no change here.
var mapBoardName = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)

type mapLayoutRequest struct {
	Layout json.RawMessage `json:"layout"`
}

type mapLayoutResponse struct {
	Layout    json.RawMessage `json:"layout"`
	UpdatedAt *time.Time      `json:"updatedAt,omitempty"`
}

func (s *Server) handleMapLayoutGet(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	p := httpx.MustPrincipal(r)
	var (
		raw     string
		updated int64
	)
	err := s.Store.DB.QueryRowContext(r.Context(),
		`SELECT layout, updated_at FROM map_layouts WHERE user_id = ?`, p.UserID()).Scan(&raw, &updated)
	if err == sql.ErrNoRows {
		httpx.JSON(w, http.StatusOK, mapLayoutResponse{Layout: json.RawMessage("null")})
		return nil
	}
	if err != nil {
		return httpx.Internal(err)
	}
	at := time.Unix(updated, 0).UTC()
	httpx.JSON(w, http.StatusOK, mapLayoutResponse{Layout: json.RawMessage(raw), UpdatedAt: &at})
	return nil
}

// handleMapLayoutPut keeps the whole document, or with `?board=` one board's
// part of it, every other part kept as stored. Either way it answers with the
// whole document as it now stands.
func (s *Server) handleMapLayoutPut(w http.ResponseWriter, r *http.Request) error {
	p := httpx.MustPrincipal(r)
	var req mapLayoutRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	layout := bytes.TrimSpace(req.Layout)
	// A saved `null` or `[]` would come back as a document the page cannot
	// read; the decoder proved the body is JSON, not the shape of this field.
	if len(layout) == 0 || layout[0] != '{' {
		return httpx.BadRequest("layout must be a JSON object")
	}
	if len(layout) > maxMapLayoutBytes {
		return httpx.BadRequest("layout is larger than %d KiB", maxMapLayoutBytes>>10)
	}
	board, scoped, err := mapLayoutBoard(r)
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	kept := layout
	if !scoped {
		err = s.putMapLayout(r.Context(), p.UserID(), layout, now)
	} else {
		kept, err = s.changeMapLayout(r.Context(), p.UserID(), now, func(stored []byte) ([]byte, error) {
			return withMapBoard(stored, board, layout)
		})
	}
	if err != nil {
		return err
	}
	httpx.SetAudit(r, "map.layout.save", mapLayoutTarget(board), nil)
	at := time.Unix(now, 0).UTC()
	httpx.JSON(w, http.StatusOK, mapLayoutResponse{Layout: kept, UpdatedAt: &at})
	return nil
}

type mapLayoutPatchRequest struct {
	Patch json.RawMessage `json:"patch"`
}

// handleMapLayoutPatch changes the whole document, or with `?board=` one
// board's part of it, by a JSON merge patch (RFC 7396): what it names is set,
// what it sets to null is removed, and everything else is kept as stored. A
// page that goes sends its change this way when the whole part would not fit
// the browser's cap on a request kept alive (64 KiB): the patch carries only
// what changed since the last save the page knows landed.
func (s *Server) handleMapLayoutPatch(w http.ResponseWriter, r *http.Request) error {
	p := httpx.MustPrincipal(r)
	var req mapLayoutPatchRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	patch := bytes.TrimSpace(req.Patch)
	if len(patch) == 0 || patch[0] != '{' {
		return httpx.BadRequest("patch must be a JSON object")
	}
	if len(patch) > maxMapLayoutBytes {
		return httpx.BadRequest("patch is larger than %d KiB", maxMapLayoutBytes>>10)
	}
	board, _, err := mapLayoutBoard(r)
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	kept, err := s.changeMapLayout(r.Context(), p.UserID(), now, func(stored []byte) ([]byte, error) {
		return patchedMapLayout(stored, board, patch)
	})
	if err != nil {
		return err
	}
	httpx.SetAudit(r, "map.layout.save", mapLayoutTarget(board), nil)
	at := time.Unix(now, 0).UTC()
	httpx.JSON(w, http.StatusOK, mapLayoutResponse{Layout: kept, UpdatedAt: &at})
	return nil
}

func (s *Server) handleMapLayoutDelete(w http.ResponseWriter, r *http.Request) error {
	p := httpx.MustPrincipal(r)
	if _, err := s.Store.DB.ExecContext(r.Context(),
		`DELETE FROM map_layouts WHERE user_id = ?`, p.UserID()); err != nil {
		return httpx.Internal(err)
	}
	httpx.SetAudit(r, "map.layout.reset", "server map", nil)
	httpx.NoContent(w)
	return nil
}

// mapLayoutBoard reads `?board=`: which part of the document a write
// changes, and whether it names one at all (without, the whole document).
func mapLayoutBoard(r *http.Request) (string, bool, error) {
	q := r.URL.Query()
	if !q.Has("board") {
		return "", false, nil
	}
	board := q.Get("board")
	if board != mapServerBoard && !mapBoardName.MatchString(board) {
		return "", false, httpx.BadRequest("board must be %q or a lowercase name of up to 32 letters, digits and dashes", mapServerBoard)
	}
	return board, true, nil
}

// mapLayoutTarget is what the audit log names a write after: the server map,
// or the board it changed.
func mapLayoutTarget(board string) string {
	if board == "" || board == mapServerBoard {
		return "server map"
	}
	return board + " map"
}

func (s *Server) putMapLayout(ctx context.Context, userID int64, layout []byte, now int64) error {
	if _, err := s.Store.DB.ExecContext(ctx,
		`INSERT INTO map_layouts(user_id, layout, updated_at) VALUES(?,?,?)
		 ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`,
		userID, string(layout), now); err != nil {
		return httpx.Internal(err)
	}
	return nil
}

// changeMapLayout rewrites the stored document in one transaction: the
// store's transactions begin IMMEDIATE, so a second write of the same
// account's document waits for this one rather than reading it before this
// one lands and writing it back without this one's part.
func (s *Server) changeMapLayout(ctx context.Context, userID int64, now int64, change func(stored []byte) ([]byte, error)) ([]byte, error) {
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, httpx.Internal(err)
	}
	defer tx.Rollback()
	var stored string
	err = tx.QueryRowContext(ctx, `SELECT layout FROM map_layouts WHERE user_id = ?`, userID).Scan(&stored)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, httpx.Internal(err)
	}
	layout, err := change([]byte(stored))
	if err != nil {
		return nil, err
	}
	if len(layout) > maxMapLayoutBytes {
		return nil, httpx.BadRequest("the whole arrangement would be larger than %d KiB", maxMapLayoutBytes>>10)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO map_layouts(user_id, layout, updated_at) VALUES(?,?,?)
		 ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`,
		userID, string(layout), now); err != nil {
		return nil, httpx.Internal(err)
	}
	if err := tx.Commit(); err != nil {
		return nil, httpx.Internal(err)
	}
	return layout, nil
}

// withMapBoard is the stored document with one board's part replaced by
// `part` and every other part as it was. A document that is not an object
// (never written, or written by hand as something else) is taken as empty.
func withMapBoard(stored []byte, board string, part json.RawMessage) ([]byte, error) {
	doc := mapLayoutObject(stored)
	if board == mapServerBoard {
		top := mapLayoutObject(part)
		// The server map's part is the top of the document without `boards`,
		// which the other canvases keep; a part that carries them would
		// write theirs over from whatever it read.
		if _, ok := top["boards"]; ok {
			return nil, httpx.BadRequest("the server map's part has no boards: write each other board with its own name")
		}
		if boards, ok := doc["boards"]; ok {
			top["boards"] = boards
		}
		return marshalMapLayout(top)
	}
	boards := mapLayoutObject(doc["boards"])
	boards[board] = part
	merged, err := json.Marshal(boards)
	if err != nil {
		return nil, httpx.Internal(err)
	}
	doc["boards"] = merged
	return marshalMapLayout(doc)
}

func marshalMapLayout(doc map[string]json.RawMessage) ([]byte, error) {
	out, err := json.Marshal(doc)
	if err != nil {
		return nil, httpx.Internal(err)
	}
	return out, nil
}

// patchedMapLayout is the stored document with a merge patch applied to the
// part `board` names: the whole document when it names none.
func patchedMapLayout(stored []byte, board string, patch json.RawMessage) ([]byte, error) {
	var target json.RawMessage
	switch board {
	case "":
		target = stored
	case mapServerBoard:
		if _, ok := mapLayoutObject(patch)["boards"]; ok {
			return nil, httpx.BadRequest("the server map's part has no boards: change each other board with its own name")
		}
		top := mapLayoutObject(stored)
		delete(top, "boards")
		raw, err := marshalMapLayout(top)
		if err != nil {
			return nil, err
		}
		target = raw
	default:
		target = mapLayoutObject(mapLayoutObject(stored)["boards"])[board]
	}
	applied, err := marshalMapValue(mergeMapPatch(decodeMapValue(target), decodeMapValue(patch)))
	if err != nil {
		return nil, err
	}
	if board == "" {
		return applied, nil
	}
	return withMapBoard(stored, board, applied)
}

// mergeMapPatch is RFC 7396's MergePatch: an object patch sets each member it
// names, removing those it sets to null, on the target read as an object (a
// target that is none is taken as empty); anything else replaces the target.
func mergeMapPatch(target, patch any) any {
	members, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	out, ok := target.(map[string]any)
	if !ok {
		out = map[string]any{}
	}
	for name, value := range members {
		if value == nil {
			delete(out, name)
			continue
		}
		out[name] = mergeMapPatch(out[name], value)
	}
	return out
}

// decodeMapValue reads JSON with its numbers kept as written, so a document
// patched comes back with every place it did not touch exactly as it was.
// Nothing (a part never written) is nil.
func decodeMapValue(raw []byte) any {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return nil
	}
	return v
}

func marshalMapValue(v any) ([]byte, error) {
	out, err := json.Marshal(v)
	if err != nil {
		return nil, httpx.Internal(err)
	}
	return out, nil
}

// mapLayoutObject is a JSON object's members, or none for anything else.
func mapLayoutObject(raw []byte) map[string]json.RawMessage {
	var out map[string]json.RawMessage
	if json.Unmarshal(raw, &out) != nil || out == nil {
		return map[string]json.RawMessage{}
	}
	return out
}
