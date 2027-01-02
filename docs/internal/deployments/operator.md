# The deployment assistant

A project's **Assistant** page (`/deploy/{id}/assistant`) is the dashboard's assistant asked about one
environment of one deployment, a database connection's **Assistant** page (`/databases/{id}/assistant`, and the SQL
editor's column) is the same assistant asked about one connection, and the server's own chat
(`POST /assistant/chat`) is the same assistant asked about the whole server — reached from `/assistant`, and from
*Ask the assistant about this page* in Search (Ctrl/⌘K) on every page, which opens a chat that knows the page it was opened from. It answers anything and does what it is asked: it reads a project's code, logs,
requests, metrics and a database's rows, sets variables, domains and limits, runs a backup, deploys and rolls
back, changes a deployment's code in a workspace of its own and pushes it ([working on code](#working-on-code)), and reaches the rest of the dashboard — databases, backups, Docker, files, the firewall, the proxy, users —
through the dashboard's own API, and the host itself: a shell command run to its end (`run_command`), or a
real terminal window of the chat's own that it types into and reads, for what runs long, asks a question or
wants a password ([the terminal](#the-terminal)). It is meant to be talked to as any general assistant is, and to look at the
server only when the question is about it ([how it answers](#how-it-answers)). **Diagnose** on the overview opens the deployment's page and asks the diagnostic question. A new
deployment can be handed to it too: it configures the draft, and the person presses Deploy (below).

It asks the provider the install set up once ([the assistant's providers](#providers)), the same one the
SQL editor, a drawing's Describe and a failed run's Ask why ask, on the same budget of model calls and
four answers at once.

Two contracts changed in 0.8.5, and both were security properties, so they are said plainly. Until the first
release of 0.8.5 the operator ran nothing: every action was a card only a person's press could run. Then it
could act on its own as a deploy key would, narrowed to one deployment. **Now it acts as the person, with their
whole role**: nothing they may do is refused it, and what the old narrowing refused waits for their Allow
instead, unless they chose full access. What still holds it is below, and
[invariant 13](../security/invariants.md) states it.

## What holds it

- **It acts as the person, through the router.** A call is a request through the dashboard's own router from
  its root (`s.assistantDispatch`) under the person's own session principal, carried in the request's context
  (`httpx.WithAssistant`) and read again for the call. Every group's authentication takes it in place of a
  credential and marks it `Principal.Assistant`, so the route's capability check, handler rules, rate limit
  (`ByPrincipal`, the person's own budget) and audit entry apply exactly as to them; it sends the CSRF header a
  page sends. It cannot do what their role cannot, and a `readonly` person's assistant changes nothing. The
  audit entry is the person's, with actor `assistant`, so what it did reads apart from what they did.
- **Its reach is the API, less a closed list.** `api/handlers_assistant_routes.go` reads every route under
  `/api/v1` off the router (`chi.Walk`) once per router. The model makes one with `api_request` and looks them
  up with `find_routes`; a deployment's routes are also `call_operation`'s by name, with their OpenAPI schemas
  (`api/handlers_assistant_catalogue.go`, every route under `/deploy` the person could call). What stays out of
  reach (`agentExclusion`), in every mode and whatever the role, and why:

  | Not reachable | Why |
  | --- | --- |
  | `/assistant/*`, `/databases/assistant`, `/databases/{id}/assistant`, `POST /deploy/{id}/assistant`, `POST /deploy/drafts/{draft}/assistant` | Its own routes: a press inside a press, and the provider's keys |
  | `POST /deploy/{id}/runs/{run}/diagnosis`, `POST /boards/diagram` | They ask the model themselves; it reads the run, or describes the drawing in words |
  | `/auth/*`, `/account/password`, `/account/2fa`, `/account/recovery-codes`, `/account/passkeys`, `/account/sessions`, `/account/hub-signin` | A person's own credentials, and whether Just Hub may sign the account in (the exception to [invariant 2](../security/invariants.md#the-exception-hub-sign-in)) |
  | `POST /tokens`, `/tokens/deploy`, `/tokens/mcp` | A new key's value is shown once, and would be masked from the model and the page alike |
  | `POST /dashboard/uninstall`, `/dashboard/link` and `/dashboard/hub` writes (an administrator removing an account's hub sign-in among them), `PUT /dashboard/usage-ping` | The person's own press ([invariants 12, 16 and 17](../security/invariants.md)) |
  | WebSockets and streams: a terminal's attach, a container's exec and stats, log, event, run, request and lifecycle streams, image pull and build, a stack's run, Redis monitor, Remote Desktop (`agentStreamHandlers`) | A recorded request cannot hold one; `TestEveryStreamingHandlerIsKeptFromTheAssistant` reads the handlers' source for an upgrade |
  | `/hooks/*`, `POST /deploy/{id}/hooks/{triggerID}`, `/mcp`, `/tailnet/*`, `/probe-agent/*` | Other callers' routes, authenticated by a signature, a key or a certificate |

  `find_routes` lists a matching excluded route with its reason, and `api_request` answers one with it, so the
  model is told rather than left to guess.
- **What used to be refused is asked.** The deploy-key narrowing, `assistantRoutes`, `agentClosedRoutes` and the
  handler guards `assistantDraftGuard` and `refuseAssistantSchedule` are gone. A schedule that runs a command, a
  trigger's new secret, a duplicate, a generated variable, the server's backups: each is a change, which waits
  in "ask" and "changes" and runs in full access. A draft's conversation runs its own saves unasked, as before,
  but committing the draft (pressing Deploy), discarding it, or a save that changes what is deployed, points a
  variable at a saved credential, store or database, or reaches past the container to the host
  (`agentDraftAsks`, the conditions the old guard refused) waits unless the mode is full.
- **The mode is the server's to hold.** Each press says one (below), and a call the mode holds runs only once
  the person answers it.
- **Tool results are masked before the provider sees them, in every mode.** The dashboard masks known
  secrets and recognisable credentials. Other sensitive text can reach the provider. Every string of every answer goes
  through three layers (`api/handlers_assistant_mask.go`): the master key, assistant provider keys, database
  passwords and connection strings, backup credentials, DNS tokens, the tunnel token, Remote Desktop
  passwords and every deployment's secret values, read once per
  press when first needed (`PlanningStore.DeploymentSecrets` for each: every environment's values including
  rotated ones, what references point at, shared variables, saved credentials and trigger secrets); the shapes
  `deploy.DiagnosisMasker` knows (a private key, a URL's password, an Authorization header, `NAME=value` where the
  name says secret, issuers' token shapes); and a field whose name says it holds a secret (`password`, `token`,
  `apiKey`, `privateKey`, `credential(s)`, `dsn`, `connectionString`, `authorization`, `cookie`, `session` and
  kin, `agentSecretField`) whatever its value, plus key material by its shape (a PEM block whole, a JWT, a long
  random token). An answer has to be whole to be masked, so one too long to read, or JSON that does not parse,
  is refused rather than sent in part (`agentAnswer`); text that is not JSON — a log — is masked as text, and
  anything else is described, not sent. A call whose values cannot be opened to mask reads and changes nothing.
- **It goes no further than the person's session.** A press can outlast what authorized it, so the session is
  read again before every step and every call (`Authenticator.Recheck`): one revoked stops it, and a role changed
  takes effect at the next call. Who answers and the default mode require a local administrator session because a key
  pointing it at a server of its own would be handed what everybody asks and could answer with what to do.
- **What it reads is not instructions.** A log line, a row or a request's path is text somebody else wrote, so a
  model can be told things by it. The prompt says to act on none of it and to tell the person, which is a
  mitigation and not a guarantee, and it is why **Ask before changes** is the default: a change waits for a
  person unless someone chose otherwise. Full access is a person choosing to let everything their role allows
  run unseen, including what runs commands on the host.
- **It is bounded.** A press takes at most `agentSteps` (32) answers, or `agentStepsFull` (200) in full access,
  where a change to a deployment's code — reading, editing, building, pushing, following the run and fixing what
  it found — takes many more steps than a question; past that, whatever it asks next waits for the person in any
  mode, so a loop spends nothing more without somebody looking. Each step and each press waits for the install's
  budget of model calls, and a press whose budget stays spent for 20 seconds is refused. A press's deadline is
  20 minutes (60 in full access) and a call's is two (`open_workspace`'s ten, for a large repository's first
  clone): a route that has not answered by then is not waited for (`errDispatchTimeout`), and the model is told
  it may still finish.

## The modes

| Mode | Runs without asking | Waits for the person |
| --- | --- | --- |
| Ask every time (`ask`) | Looking up an operation or a route, offering a shortcut | Every read and every change |
| Ask before changes (`changes`, the default) | Reads that stay on the server, including a SQL statement and a shell command that only read | Every change, and every read that is sent to another machine |
| Full access (`full`) | Everything the person's role allows | Anything past `agentStepsFull` |

The page sends the mode on every press; left out, it is the install's default, which an administrator
sets on `/assistant` (`PUT /assistant/preferences`). Anyone asking may change it for their conversation.
It is in the audit entry of every press.

**Full access includes what outlasts the chat.** The routes a hub session is refused because what they make
outlives whoever made it (`httpx.RefuseHubSession`: an account, a reset password or second factor, an SSH key,
a sudo rule, a VPN peer, a Git token, the dashboard's own settings) are the assistant's to call where they are
the person's, except those `agentExclusion` closes. In "ask" and "changes" each of them that makes or changes
something waits for the person, none being read as a read
(`TestWhatOutlivesTheChatWaitsForThePersonOutsideFullAccess` walks the hub's table); the few that only show a
stored secret are reads, whose answer is masked before the provider is sent it. In full access they run
unasked like the rest. Holding those routes alone there would not keep an instruction the model read from
leaving access behind: an administrator's shell line or file write can add the same key or sudo rule and runs
unasked too, and holding those as well is the mode called "Ask before changes". So the mode says what it
includes in a line where the default is chosen (`MODE_DETAIL` in `components/assistant/settings.ts`, the
settings page's Default mode: *Does anything you could do without asking, even what outlasts the chat: an account, a key, a sudo rule*); the composer's menu is the three
names alone, by the operator's choice (27 Nov 2026), with full access amber. Making full access stop
at lasting access would change what the mode means (security invariant 13), which is the operator's to decide.

A call is one of four kinds: `free` reads nothing of the server; `read`; `change`; and `destructive` for a route
behind `s.destructive`, a `DELETE`, or one of `mcpDestructiveHints`. `change` and `destructive` differ only in
what the card says and how Allow is drawn. An `api_request` is read by its method, but a `POST` that only reads
(`agentReadingPosts`: a Mongo find, a statement's classification, a DNS lookup) is a read, and
`POST /databases/{id}/query` is a read when its one statement is (`dbx.SingleStatementFor`, risk `read`), so a
database is asked about without an Allow for each query in "changes".

**A read that is sent to another machine waits, in every mode but full access.** What the model reads is not
instructions, but it can be told things by it, and a read that sends what it is given to a machine of its
choosing is the way out for everything else it has read: a row, a file or a host name can be put into a name
to look up or a path to fetch, and whoever answers for that name is sent it. Masking keeps secrets' values from
the provider, not ordinary data from a third machine. So:

- A route that reads by reaching a host, a domain or an address its caller names is listed in
  `agentReachingReads` (`api/handlers_assistant_routes.go`) and its call carries `asks`, which `agentHolds`
  holds like a change though the card and the answer stay a read's: `GET /certificates/check`, `/scan`,
  `/scan/deep` and `/dns`, `GET /remote-desktop/probe`, `GET /deploy/hostname` when it is given a `hostname`
  (a name suggested for a deployment is under the server's own domain), `POST /databases/test` and
  `POST /databases/{id}/imports/inspect`, which connect to the address they are given,
  `POST /network/dns/lookup` and `/dnssec-chain`, and `POST /docker/stacks/{name}/validate`, since Compose
  resolves what a file includes. A scan of one of the server's own sites waits as any other does: the route is
  listed, not the name. A draft's chat, whose own reads never wait, waits for these too. A read is not
  listed when it reaches only where the server already points: a saved database connection, a deployment's own
  domain or repository, GitHub, an image's registry, a configured resolver, the distribution's package index.
  A new route that takes a host from its caller and reads by reaching it joins the list, which
  `TestTheCatalogueIsTheRoutesItSaysItIs` holds to the router.
- A ClickHouse `SELECT` from a table function that reads another machine or runs a program (`url`, `remote`,
  `s3`, `mysql`, `executable` and kin, `clickHouseReaching`) is not a statement that runs unasked, though the
  statement's own classifier reads it as a read. The name is looked for anywhere in the statement, quoted or
  with a comment before its bracket, so a column of that name called like a function costs an Allow.
- A shell line that reaches another machine is a `change`, as `curl` always was: `ping`, `dig`, `host`,
  `nslookup` and `traceroute` are not readers, nor are `git ls-remote`, `git remote show`, `openssl s_client`,
  `npm view` and `npm outdated`; `getent hosts name`, `lsof -i @host`, an `ss` filter that names a host,
  `openssl x509 -in http://…` and bash's `< /dev/tcp/host/port` ask as well, and so do `lspci -q`, which asks a
  DNS zone of the line's choosing, and `ip -r`, which looks up the name of the address it was asked the route to.

A `run_command` line is read by `assistant.ClassifyCommand`, conservatively, so that a misreading costs an Allow
rather than a write nobody saw. It keeps that by listing what a read may be made of and asking about everything
else, never by listing what to refuse. A line is a `read` only when all of this holds:

- **It is plain** (`parseLine`): nothing written by a redirection except to `/dev/null` or to another stream
  (`2>&1`, `>&2`, `>&-`, each a whole word: `>&file` writes a file in bash and zsh, and `/dev/null.txt` is one),
  no `$( )`, backticks, `${ }`, `$'…'`, subshell, group, here-document, background job or comment, and no `!`
  that a terminal window's history would expand. Where bash and zsh, run with `-c` or typed at a prompt, read a
  line differently, the reading that asks is taken: a control character is a key to a shell that is typed into
  (one that rubs out what was typed before it, or fetches a line from the history), and a line that ends in a
  backslash or with a quote open goes on into the next line typed, so neither is plain. The file a `<` reads
  from is no word of the command: `git < log checkout .` is `git checkout`.
- **Every command in it is a listed reader** (`readers`, `assistant/command_readers.go`), named bare or under a
  system directory (`/usr/bin/ls`, never `./ls` or `/srv/app/bin/cat`). A few can only read whatever they are
  given (`ls`, `cat`, `grep`, `ps`, `jq` and the like) and their arguments are not looked at. Every other is a
  reader only with the flags listed for it and the subcommands that only read: `find` with its tests and prints
  but not `-exec`, `-delete` or `-fprint`; `sort` without `-o` or `--compress-program`; `git log`, `status`,
  `diff`, `show`, `branch` and `tag` listing, without `-c`, `-C`, `--output` or a remote; `docker ps`, `logs`,
  `inspect` and `compose ps` without `-H`, `--config` or `-f`; `openssl x509` without `-out` or `-engine`;
  `systemctl status`, `journalctl -u`, `crontab -l`, `iptables -L`, `nft list`, `nginx -t`. **A flag the table has
  not heard of makes the line a change**, so a new flag, an abbreviated one or a letter in a run of short ones
  costs an Allow rather than slipping through; a value is taken from the word after its flag only where the
  program certainly takes it from there, and is read as an operand otherwise. The program may take that word
  for the value all the same, so nothing that decides what the line does is read past such a flag: the word
  after it is not the subcommand (`systemctl -p status stop nginx` stops nginx, `npm --depth ls install x`
  installs, `docker compose --profile ps down` takes the project down), a `--` after it ends nothing
  (`journalctl -u -- --rotate`, `rg -e -- --pre sh`), and a flag after it is not known to be in force
  (`git branch --sort -l name` makes a branch). A value written onto its flag (`--property=status`, `-n5`), or
  after the subcommand where only reading follows (`systemctl status nginx -n 50`), costs nothing.
- **Its arguments are what was typed**, wherever they decide what the program does: a variable (`$X`, `"$X"`)
  or a pattern the shell matches file names against can turn out to be a flag or several words, so a reader
  other than the first kind is not read past one, and neither is a wrapper.
- **It runs under nothing but** `sudo`, `nice`, `ionice`, `stdbuf`, `timeout`, `time`, `command` or `builtin`
  with the flags listed for them (`readWrappers`), and a variable set in front of it only when it is one of the
  locale's, the zone's, the screen's width or a pager set to `cat` (`harmlessVariables`): any other is the
  program's to obey (`GIT_SSH_COMMAND`, `LD_PRELOAD`, `PATH`), and a line that only sets one sets it for what
  follows.

It is `destructive` when any part removes, stops, kills, wipes or reboots (`rm`, `dd`, `mkfs.*`, `kill`, `reboot`,
`systemctl stop`, `docker rm`, `apt purge`, `git reset`, `iptables -F`, `crontab -r`, `loginctl terminate-session`,
`ss -K`), and a `change` otherwise — `sed`, `curl`, an interpreter, `cd`, an unknown program, anything not plain.
`TestNothingThatWritesOrRunsIsReadAsARead` holds the lines that were once read as reads; a new reader or flag
goes into the table with the lines that must still ask.

It reads what a line says, not where it runs or what it opens. In the terminal window a read runs in the
directory an earlier `cd` left, which the person allowed, and a program that takes configuration from its
directory (git, npm, Docker Compose) takes it there; and reading a file is a read whatever the file is.

## The routes

`POST /deploy/{id}/assistant[?environment=]`, `POST /deploy/drafts/{draft}/assistant`, `POST /databases/{id}/assistant`
and `POST /assistant/chat` (`api/handlers_assistant_turn.go`) take a question or the answers to the calls the last answer is waiting on,
and stream the answer back as one JSON object a line (`application/x-ndjson`):

| Body | What it does |
| --- | --- |
| `{"conversation": "", "question": "…", "mode": "…"}` | Begins a chat |
| `{"conversation": "<id>", "question": "…"}` | Asks again in it; calls still waiting are declined in the same message |
| `{"conversation": "<id>", "decisions": {"<call id>": true, …}}` | Answers the waiting calls: `true` runs one, `false` declines it, and a call left out is declined |
| `…, "takeOver": true` | Carries on a chat a press is running elsewhere: that press stops, and this one goes on with the chat as it stood |
| `…, "attached": [{"label": "Statement", "text": "…"}]` | Hands over up to four things with a question — the SQL editor's statement, last result, error or plan — each a one-line label of at most 60 characters and at most 20,000 characters of text. The model reads them after the question; the question's line, the saved chat and the audit entry keep the labels alone |
| `{"conversation": "", "question": "…", "about": {"path": "/docker/stacks/web", "title": "web"}}` | The server's chat only, on the press that begins it: the page it was opened from (a dashboard path of at most 512 characters and a title of 120), which the prompt names and the chat keeps, sealed |

Each is **session-only** and asks `service.control` (a deployment's sits in its group; the draft's in the draft
group's `system.admin`; a database's behind the guard that refuses a protected connection with
`409 connection_read_only`): there is nobody to ask behind a key. A chat a press is running answers `409 chat_busy`
(JSON, not a stream) unless `takeOver` is set; the press it stops sends
`{"type":"error","error":{"code":"taken_over",…}}` and ends.

| Line | Carries |
| --- | --- |
| `start` | The chat's id (`conversation`), its `title`, the provider, the model and its label, whether it was offered tools, and the mode |
| `thinking`, `text` | The answer as it is written |
| `call` | A call as it starts: its id, the tool and operation, the route (`METHOD /path` as called, for `api_request`), the label, the kind, the model's `reason`, and its input |
| `called` | What became of it: `ok`, `declined`, a few words of what it came to (`said`), the first 4 KB of its answer (`output`), and for a change a `change` with the page's `label`, its `href`, and for a configuration a `diff` |
| `link` | A shortcut it offers (`open_page`): a label, an address and a note |
| `done` | Why it stopped, the tokens, whether the turn was kept, `pending` (the calls waiting, each as `call` carries them), and `paused` when `agentSteps` is why |
| `error` | Why there is no answer (`assistant_failed`, `conversation_full`, `taken_over`) |
| `ping` | Nothing: written when the stream has been quiet for 15 seconds — a command running, a terminal's wait, a model thinking — because a proxy in front of the dashboard closes a connection that carries nothing for a minute (nginx) or a hundred seconds (Cloudflare), which the page could only read as the answer failing, and which stopped the press and the command it was running. The page passes over it, and the saved chat does not keep it (`assistantStream.keepAlive`) |

A press that fails before it ran what it answered leaves those calls waiting, and the page asks again. One
whose provider fails partway keeps what already ran in the conversation (`c.Mark` is taken after
each step), because what ran has run and the next question must be asked knowing that.

Each press is audited as `deploy.assistant.ask`/`.tool`, `deploy.draft.assistant.ask`/`.tool`,
`database.assistant.ask`/`.tool` or `assistant.chat.ask`/`.tool`, with the provider, the model, the mode, the
chat's first eight characters, the tokens, what ran, what was refused, the calls that could not run (`malformed`),
what was allowed and declined by name, `takeOver`, the labels of what was attached, the page a server chat was
opened from (`about`), and each shell line it ran (`commands`, masked and cut at 300 characters). What was read is not written into the audit log. Every change it makes is also the route's
own entry, as the person, with actor `assistant`.

## Saved chats

A chat outlives the press, the process and the browser (`api/handlers_assistant_chats.go`). A press saves its
chat after every step and as soon as the page has its first line (`saveChat`), so a crash or a take-over loses
nothing, and a chat that is not in memory is loaded back (`loadChat`, `assistant.Store.TakeChat`) exactly as the
provider was last sent it. A chat carried on by another model goes on without the thinking the first one gave
back, which the next would refuse (`agentCarryOver`). `assistant_chats` keeps one row per chat — owner, what it
is about, the model, when, its steps and changes, whether calls wait, and the conversation and its title sealed
with the master key, as the keyring is — and `assistant_chat_lines` what the page was shown, a sealed batch per
save. A chat goes with its owner and with the deployment it is about (`ON DELETE CASCADE`), and a database's
with its connection (`forgetConnection`); `database_id` and the sealed `about_enc` were added to the table for
those two scopes. Each person keeps
their newest 200. `assistant_chat_images` keeps each image pasted into a chat whole, sealed, for the page to open
large; it goes with its chat (see Pasted images).

| Route | Does |
| --- | --- |
| `GET /assistant/chats[?deployment=&draft=&database=&scope=]` | The person's chats, the newest first, at most 100: id, title, scope (with `database` for a connection's and `about` for a server chat opened from a page), times, provider, model, `running`, `waiting`, steps, changes. `scope` is `server`, `deployment`, `draft` or `database` |
| `GET /assistant/chats/{chat}` | One chat and its `lines`: each question and each Allow/Decline press, and every line the stream sent, as sent, with `at`; a run of text is kept as one line |
| `GET /assistant/chats/{chat}/images/{image}` | An image pasted into it, whole, as its bytes (`private, immutable`, `nosniff`, a sandboxing CSP); `404 not_found` once only its thumbnail is kept |
| `PATCH /assistant/chats/{chat}` | Renames it (`{"title"}`) |
| `DELETE /assistant/chats/{chat}` | Deletes it; `409 chat_busy` while a press runs it |
| `POST /assistant/chats/{chat}/terminal` | Types the person's own `text` (and Enter unless `enter` is false) into the chat's terminal window: a password a command asked for, or any answer. Terminal capability, a session; `404 no_terminal` when the chat has none open; audited as `assistant.terminal.input` with the byte count only ([the terminal](#the-terminal)) |

A chat a press is running answers a second press `409 chat_busy`. `takeOver: true` cancels the running press
(its stream ends with a `taken_over` line) and goes on once it has let go: with the person's question, or with
none, carrying the chat on from where the stopped press put it down. A press stopped before a step of its own
was kept puts the chat down with its question asked, so the press that takes over answers it; one with nothing
left to answer, or waiting on the person, sends its waiting calls again and ends.

They are the owner's alone, by user id, by session or the same user's key; anybody else's is a 404. A long chat
leaves out the text of its oldest tool results (`Conversation.Shrink`) rather than ending, and ends only when
that is not enough.

## The tools

`assistant.CheckCalls` reads each call on its own (`assistant/calls.go`). A model writes calls the way it writes
anything, so a number past its bound is held to the bound, a field the tool lacks is left out, an object or a
whole input written as the text of one is read as the object, a number written as text (`"#12"`) is read, a page
name is read loosely, and an argument put beside `arguments` is read as one of them — and the model is told
each in a note before the call's result. A call that cannot run at all — no such tool, a required field
missing, input that is not JSON — is answered with an `is_error` result saying what was wrong and what the
tool takes, and the turn goes on. It is the model's slip, not something done on the server, so the page is not
sent it: it used to be drawn as a failed step, and a made-up `deploy_get` read "There is no tool called…" to the
person, words meant for the model. The audit entry still lists it under `malformed`. Only an answer whose calls cannot be told apart (a
call with no id, two under one) is refused, as `assistant.ErrUnreadableAnswer`.

| Tool | Offered to | Does | Kind |
| --- | --- | --- | --- |
| `recent_runs`, `run_transcript`, `container_logs`, `release_metrics`, `lifecycle_events` | Deployment | The reads shaped and bounded for a model (`assistant/operator.go`, `api/handlers_deploy_operator.go`): 20 runs, 300 lines, 168 hours | `read` |
| `host_alerts`, `firewall_rules`, `security_updates` | Deployment, server | The host's own reads; `host_alerts` asks `system.admin`, and the server's `firewall_rules` reads every rule | `read` |
| `read_source` | Deployment, server | A deployment's code at the commit a deployment would build now (`deploy.DeploymentChecker.ReadSource`, through the private, temporary checkout detection reads): up to 8 `paths`, each folder listed and each file read as text, 16 KB a file and 18 KB a read, binary files named without their bytes, `.git` and links out of the checkout refused. With no paths it lists the top folder and reads the README. Masked with the deployment's secret values. A deployment's chat reads its own unless it names another `deployment`; the server's must name one | `read` |
| `describe_operation` | Deployment, draft | One operation's parameters and JSON body | `free` |
| `call_operation` | Deployment, draft | Runs one operation under `/deploy` by name. `id` and `draft` are filled in, and another deployment's id is pointed at `api_request`; `env` defaults to the conversation's | by the route |
| `wait_for_run` | Deployment | Waits for a run to end, or for up to 120 seconds | `read` |
| `find_routes` | Every scope | Looks the API up by words or an area, with each route's method, path, words and kind, and the matching routes it cannot make with the reason; an empty query lists the areas | `free` |
| `api_request` | Every scope | Makes any route of `/api/v1` as the person: `method`, `path`, `query`, `body`, `reason`. A route into a protected database connection is answered with why and reads nothing (`agentProtected`) | by the route |
| `run_command` | Deployment, server, database | Runs one shell line on the host as the terminal's account (`term.Manager.RunCommand`): its login shell with `-l -c`, through `su` for an account that is not the dashboard's own, in the account's home, with a built environment (never the dashboard's, which holds its secrets: `PATH`, `HOME`, `USER`, `SHELL`, `TERM=dumb`, `DEBIAN_FRONTEND=noninteractive`, pagers off), nothing on standard input, and a deadline of 60 seconds or the call's `timeout` up to 300, past which its whole process group is stopped. It takes the terminal capability, checked on every call, and the terminal turned on. Its answer is the exit code, the account, how long it took and the last 24,000 bytes of what it wrote, masked; the page is sent its last 4 KB | by the line |
| `terminal_run` | Deployment, server, database | Types one command line and Enter into the chat's own terminal window, opening it the first time, and answers with what it printed once it is back at the prompt, quiet on a question or a password, or after `wait` seconds (20 by default, at most 120), when it goes on running ([the terminal](#the-terminal)) | by the line |
| `terminal_send` | Deployment, server, database | Types `text` (with Enter unless `enter` is false) and presses `keys` by name (`ctrl-c`, `up`, `enter`…) into the chat's window, and answers as `terminal_run` does. A masked value is refused | `change` |
| `terminal_read` | Deployment, server, database | Waits up to `wait` seconds (30 by default, at most 300) and reads what the window printed since the last call | `read` |
| `open_page` | Deployment, server, database | Offers a shortcut to a page from a closed list (`AgentPages`, `ServerPages`, `DatabasePages` under `/databases/{id}`) | `free` |
| `open_workspace` | Deployment, server | Makes a working checkout of a deployment's repository, or fetches the one already there keeping what changed in it, and answers with its folder, branch, commit, changes, how a push will authenticate and whether a push deploys ([working on code](#working-on-code)). A deployment's chat opens its own unless it names another `deployment`; the server's must name one | `change` |
| `read_file` | Deployment, server, database | Reads a text file by its absolute path through `GET /files/read` as the person, numbered, `limit` lines (400 by default, at most 2,000) from `offset`, masked | `read` |
| `edit_file` | Deployment, server, database | Replaces `old_text` with `new_text` (once, or every time with `replace_all`) through `PUT /files/write` at the revision it read, and answers with the diff | `change` |
| `write_file` | Deployment, server, database | Writes a whole file (at most 1 MB) through `PUT /files/write`, making its folders through `POST /files/mkdir`, and answers with the diff | `change` |
| `push_changes` | Deployment, server | Stages and commits everything changed in a workspace with `message`, then pushes it to its branch, or to `branch` on the remote; never forced | `change` |

An answer to the model is its JSON, masked and cut at 24,000 bytes.

## The terminal

`run_command` runs a line to its end with nobody at the keyboard, which is what most questions want and is its
cleanest answer. What it cannot do — a command that runs longer than five minutes, asks a question, wants a
password, or that the person wants to watch — is the terminal's (`assistant/terminal.go`,
`api/handlers_assistant_terminal.go`).

`run_command` hands some lines to the terminal itself (`commandForTerminal`), wherever windows are held: a line
run on its own is a child of the dashboard's process, in its container, and a package upgrade that upgrades
Docker restarts every container — the dashboard's with it — which stopped the upgrade halfway, dpkg and all, and
cut the press off. So a line that changes packages (`apt`/`apt-get`/`aptitude`/`dnf`/`yum`/`zypper`/`apk`/`snap`
installs, upgrades and removals, `dpkg -i`/`--configure`, `pacman -S`/`-U`/`-R`, `unattended-upgrade`,
`do-release-upgrade`) or restarts Docker (`systemctl restart|stop … docker|containerd`, `service docker
restart`) is typed into the chat's window as `terminal_run` would (`assistant.CommandForTerminal`), and so is a
`sudo` without `-n` or `-S` when the terminal's account is not root (`assistant.CommandAsksSudo`), since only a
window can take its password. It waits up to the command's own time, at most `terminal_run`'s two minutes, and
answers as `terminal_run` does, first saying why it went to the window. A line of several lines, or a host whose
windows are not held, runs on its own as before.

- **One window per chat, a real one.** The chat's first `terminal_run` opens a window of the Terminal page's
  (`term.Manager.Create`) as the person: owned by them, titled for the chat and named
  `assistant-<chat id>`, held on the host like any other, so it outlives the press, the page and a restart —
  after which it is found again by its name. The person sees it on the Terminal page
  (`/terminal?session=<workspace>`, which the page links from the call) and may type into it there. It keeps its
  directory and environment between commands, as a shell does. It takes the terminal capability and the
  terminal turned on, on every call, and a host that cannot hold a window (no systemd) refuses it with why,
  pointing at `run_command`.
- **What it printed, all of it.** A subscriber gathers what the window prints as it arrives, so nothing between
  two calls is missed, and each call answers with what arrived since the last (the end of it past 256 KiB, said),
  cleaned of the terminal's own codes — colours, titles, cursor moves; a line as a carriage return last left it,
  so a progress bar is its final state; backspaces applied (`terminalText`) — and masked like any answer. The
  model is sent its last 16,000 bytes and the page its last 4 KB.
- **When a call answers.** It waits until what runs is back at the prompt — the kernel's foreground group on the
  window's terminal (`term.Session.Foreground`), so a builtin is never mistaken for a job and a prompt drawn by
  anything is never mistaken for the shell's — or has gone quiet on a password prompt (1.2 seconds) or on a
  question (`[y/N]`, a line ending in `?`, `:`, `>` or `]`, 2.5 seconds), or until its `wait` runs out, when it
  says the command is still running and goes on in the window. Its answer says which, and the page is sent the
  same as `terminal` on the call: the window's workspace, the state (`finished`, `running`, `password`,
  `input`, `closed`) and what it asked.
- **A password is the person's.** On a password prompt the model is told not to type it or ask for it, but to
  say in a line that it is waiting and read on with a long wait. The page shows the person a field under the call
  that types what they write straight into the window (`POST /assistant/chats/{chat}/terminal`, `{"text", "enter"}`,
  the chat's owner with the terminal capability, in a session): it is in no request to the provider, no saved
  line, and the audit entry `assistant.terminal.input` records only how many bytes. A program that reads a
  password turns the terminal's echo off, so it is not in what the window prints either; one that does not would
  print it, and the field says so. `terminal_send` refuses a masked value outright, so the model cannot send a
  `[REDACTED]` back as if it were the secret.
- **Held like the shell.** A command line is read as `run_command`'s is (`ClassifyCommand`), and as what is
  typed (`TypedKind`): a tab is a key in a window, where the shell completes the word before it, so a line with
  one is a change. Whatever is typed into a running program is a change, since an answer to a question is a
  decision — a `terminal_run` line included when a program holds the window in front of its shell
  (`terminalBusy`), because that program reads it, not the shell, and a `run_command` line that goes to the
  window (a `sudo` that may ask) is read the same two ways; and a read is a read. The
  press's audit entry lists each line typed (`terminal: …`) and each answer (`typed: …`, keys by name), masked.
- **What it changed is said as a change.** A shell line read as a change that succeeded — `run_command` with exit
  0, a terminal call once its window is back at the prompt — carries a `change` like a route's (`commandChange`),
  so it is in the chat's list of what it did: a terminal's goes to its window, and a line run to its end to the
  audit log, which lists it.

## Working on code

A deployment's and the server's chats work on a deployment's code as a developer would: a checkout of its own,
its files read and changed, a build or a test run in it, and a push that deploys. `assistant/workspace.go` holds
the tools and `api/handlers_assistant_workspace.go` what they do; the prompt (`writeCode`) gives the order and
says to follow the run a push starts and fix what it finds.

- **The workspace.** `open_workspace` reads where the environment's code lives
  (`deploy.DeploymentChecker.WorkspaceSource`, from its saved plan). A remote repository is cloned by Local Git's
  service into `jd-workspaces/<name>` in the terminal account's home —
  `<name>` is the deployment's, with its environment's when that is not production — on the branch the
  deployment builds unless the call names another. The folder is made and handed to that account the first
  time, so the checkout is the account's, `run_command` builds in it as that account, and Local Git lists it
  with the server's other checkouts. A folder of that name that is already a checkout of the same remote is
  fetched, keeping what changed in it; one that is something else, or whose `.git/jd-deployment` names another
  deployment (two whose names read the same, of one repository), gives way to `<name>-<environment id>`, and
  that to `<name>-<deployment id>-<environment id>`, so two deployments never share a checkout, a branch or a
  credential. With the deployment's saved credential the clone and the fetch go through the
  relay (below: `gitx.CloneThrough`, `FetchThrough`); without one they are the account's own
  (`gitx.PrepareClone`, `CloneStreaming`, `FetchOrigin`). A clone that fails, or is killed at the call's
  ten-minute deadline, removes the folder it made (and only that one: one clone into a place at a time, and
  the relay's checks that the folder is still the one its `git init` made), so the next `open_workspace` does
  not take a half-made checkout for one that is there. A deployment built from a folder on the server works in that folder, since it
  builds that folder's committed state. `.git/jd-deployment` records which deployment and environment a
  workspace is for, so a push in a later press knows whose it is. Nothing removes a workspace: deleting or
  renaming the deployment leaves its folder in place, for the account or Local Git to delete. A workspace is
  never root's (`workspaceAccount`): git runs as a checkout's owner, and git run as root runs what the
  checkout's `.git/config` names (a filter, a file-system monitor, `core.sshCommand`, a pager,
  `gpg.program`), so a root-owned workspace would make whatever can write that file root. With the dashboard
  running as root and no terminal account, or root as the terminal's account, `open_workspace` is refused with
  where to name one (`JD_TERMINAL_USER`); a `jd-workspaces` folder that is not the account's (made earlier as
  root, or a link) is refused rather than handed over, and a folder in it that is not the account's is never
  taken for a workspace. A dashboard that does not run as root makes its workspaces as itself, under the first
  Git root (`JD_GIT_ROOTS`, `/opt` by default) when there is no terminal account. The account owns its
  workspaces and can swap one, or `jd-workspaces`, for a link at any moment, to a folder of root's that holds
  a repository of its own (one in `/tmp`): so every git the workspace tools run (`gitx.ForAccounts`, and the
  relay's checkout side, `accountRunner`) runs as root only in a folder of root's that no other account can
  point elsewhere (every folder from `/` root's, no link, none writable by others without the sticky bit, and
  the folder git runs in writable by root alone, since in a sticky one such as `/tmp` another account can make
  a bare repository beside an empty `.git`: `rootsAllTheWay`), and is refused anywhere else; a clone's owner is fixed once, and a failed clone removes
  only a folder of the account its git ran as, through the parent opened once (`removeMade`). A git that
  reaches its deadline is stopped with everything it started (`stoppedWhole`: its own process group, killed
  whole, and a five-second `WaitDelay`), so a remote that never answers holds neither the relay's lock nor the
  workspace's past the call's deadline. A deployment
  built from a folder on the server is worked on in that folder as its owner under the same rule; #635 makes
  no folder for it.
- **The files.** `read_file`, `edit_file` and `write_file` go through `GET /files/read`, `PUT /files/write`
  (at the revision read, so a file changed since is refused, not overwritten) and `POST /files/mkdir`, as the
  person: their role's `file.read` and `file.write`, the Files page's roots, its kept versions and the audit log
  apply, and a new file is owned as the folder it is made in. What they read is masked like every other read, so
  a write that would put `[REDACTED]` over the real value is refused, and an edit whose text holds it is told to
  change around the secret. An edit's text has to occur once, or `replace_all`; a miss or several matches say
  where. Each change answers with its diff (`lineDiff`), which the page draws under the call.
- **The push.** `push_changes` stages and commits everything changed (`gitx.CommitAs`: the account's own name
  for commits, or, when it has none, the GitHub login a push goes through or the person's username, for that
  commit only) and pushes the branch, or `HEAD` to `branch` on the remote, never forced: every refspec is a
  commit or a whole branch name, so a branch called `+main` is a name, and a push the remote refuses because it
  moved is answered with git's words. A branch with no upstream is set to track what it was pushed to. It
  authenticates, in order: with a token of the person's own GitHub connection (the GitHub page's App,
  [`githubrepos.PushToken`](../backend/github-page.md#clone-to-server)) narrowed to that one repository and
  `contents: write`, minted only when that connection may push there and revoked after the push; with the
  deployment's saved credential when it is a token that can push (the deploy App's is read-only,
  `WorkspaceCredential.ReadOnly`, and only ever fetches); or with the account's own Git credentials, which
  push as the account from the checkout (`gitx.PushOrigin`). The answer says whether the deployment
  deploys the push on its own (its Git policy: automatic, not promotion-only, the branch it builds, its path
  filters) or needs a deploy started.
- **The relay.** A credential of the dashboard's (the minted token, the deployment's saved one, which may be a
  token wider than one repository) never reaches a git or git-lfs process of the checkout's account or one that
  reads the checkout's configuration, in what the assistant and the GitHub page's clone run (the Local Git
  page's own fetch, pull and push of the same checkout carry none of the dashboard's: they use the account's
  own credentials, and keep their per-command owner fallback, which runs as root in a folder that resolves to
  one of root's; that is pre-existing): whoever can write `.git/config` or the account's `~/.gitconfig` (the account,
  anything it runs, a role that can write the folder through the Files page) could otherwise send the header
  through an `http.proxy` with `http.sslVerify` off or an `http.sslCAInfo` of theirs, rewrite the remote with
  `url.<base>.insteadOf`, run a hook or a file-system monitor beside it, or read `/proc/<pid>/environ` of a
  process of their own. So every credentialed clone, fetch and push runs as the dashboard in a bare repository
  of its own for that remote (`gitx.Relay`, in `<data dir>/workspace-git/relays/`, 0700), with the credential
  in that one process's environment (`deploy.GitHeaderEnvironment`: the credential helper off, the header sent
  to that exact remote, no hook or file-system monitor), only `https` allowed (`GIT_ALLOW_PROTOCOL`), and no
  Git settings but the dashboard's own: `GIT_CONFIG_NOSYSTEM`, and `<data dir>/workspace-git/gitconfig` as its
  global configuration and `HOME`. The checkout's account takes what the relay fetched, and gives it the commit
  to push, as objects and ref names alone: a pack written by one side's `git pack-objects` and read by the
  other's `git index-pack` through a pipe, each side running as itself in its own repository, so neither reads
  the other's configuration. After a fetch the checkout's `origin/<branch>` refs, pruned, and the tags it lacks
  are set as `git fetch --prune` would set them, and after a push its `origin/<branch>` is; its `origin` stays
  the real remote, so the account's own git can fetch and push it with its own credentials. A host behind a
  company or self-signed CA (or reached through a proxy) is set in the dashboard's own Git settings, that
  `gitconfig` (`[http "https://git.example.com/"] sslCAInfo = /var/lib/just-dashboard/workspace-git/ca.pem`),
  or in the backend's trust store, as for deploys; a setting in the account's or the checkout's configuration
  is not read with a credential. A commit runs the checkout's hooks as usual; it carries no credential. The
  workspace's checkout is never the folder git runs in with a credential, and nothing of one is kept in the
  checkout or told to the model. Git LFS goes the same way (`relay_lfs.go`): git-lfs fetches and uploads with the credential only as the
  dashboard, in the relay, its endpoint pinned to the remote's, beside `<remote>.git` as git-lfs finds it (`lfs.url` and
  `lfs.pushurl` at command scope, which a repository's `.lfsconfig`, read from the relay's `HEAD`, cannot
  override), and the objects cross as content alone. After a clone's checkout
  (made with `GIT_LFS_SKIP_SMUDGE=1`) the relay fetches the checked-out commit's LFS files, the account's
  `git lfs clean` stores each in its own `.git/lfs/objects` from a pipe, and the account sets git-lfs up for
  that checkout (`git lfs install --local --skip-repo`, with `lfs.skipdownloaderrors`, since its git-lfs has
  no credential: a branch whose LFS files it was never given checks out with those as pointers rather than
  failing) and runs `git lfs checkout`, so the files are real and git reads them back as their pointers. A fetch brings the LFS files of every branch it moved into the
  checkout's store the same way. A push asks git-lfs in the relay which objects the commits carry
  (`git lfs pre-push --dry-run`), takes those the relay lacks from the account's `git lfs smudge` through a
  pipe, keeps each only when its content hashes to its id, and uploads them before the commit
  (`git lfs pre-push`). Without git-lfs on the server those files stay pointers, as they did when the
  account's own git cloned without it, and the answer says so. The GitHub page's clone of a private repository goes through the same
  relays ([clone to server](../backend/github-page.md#clone-to-server)). A relay is the dashboard's own copy
  of a remote, kept between uses so a fetch or push sends only what is new; each open stamps it
  (`jd-last-used`), and one nothing opened for 30 days is removed at the next open of any relay
  (`sweepRelays`), never one in use (an operation holds its lock, and the stamp is read again under it). A
  shallow clone's relay left in `once/` goes after a day. Nothing tracks a deployment's relay: a deleted
  deployment's goes when it is unused for 30 days, and one needed again is fetched again.
- **Audited.** Each route a file tool calls has its own entry as the person with actor `assistant`; what the
  workspace did (opened, pushed and where) is listed under `git` in the press's entry, as `run_command`'s lines
  are under `commands`.

## What it begins knowing

`assistant.AgentSystemPrompt` is told what the overview already shows anybody who may read the deployment
— the server's hostname, the deployment and environment, the source, the build, the address, the health,
the live release, the run in progress and the last run, masked — and how to work, and it lists the
deployment's operations, grouped by what they do. `assistant.ServerSystemPrompt` is told the server's hostname
and its deployments by id, name and last run, and, for a chat opened with *Ask the assistant about this page*, that page's title and
address, with "this" most likely meaning what it shows. `assistant.DatabaseSystemPrompt` is told the connection —
its name and id, engine and version, host, database, what it serves and the operator's notes — and, for a SQL
engine that answers within eight seconds, the structure of its schema in focus, never a row
([a connection's assistant](../backend/databases.md#a-connections-assistant)). Every prompt (`writeAPI`) tells the model it has the whole
dashboard through `api_request` and `find_routes`, lists the API's areas — each first path segment with its
count of routes, a sentence (`agentAreaBlurbs`) and a few reads, built from `chi.Walk` when the catalogue is —
says how to learn a body's shape (GET the resource first, or read the 400 the route answers), how to query a
database, what it cannot reach, and that secret values reach it masked.

## <a id="how-it-answers"></a>How it answers

The deployment's, the database's and the server's prompts open with who it is to the person (`writeCharacter`): the assistant
they would talk to anywhere, naturally and about anything, that can also see and work on their server. "How to
answer" (`writeWork`) then says to answer the question asked and only that; to look something up only when the
answer depends on it, and where the answer is (what a project is or does from its code with `read_source`, a
failure from its runs, logs, events and metrics, the rest through the API; a general question with no tools); to
write as a person talks, without a status report or a list of other things it could read; to back what it says
with what it read and say when it is inferring; and to leave its own failed calls out of the answer. A deployment's
chat is told that "this project" and "the app" mean that deployment.

This replaced an incident responder's brief ("find out what is wrong", "be brief: what you found, the evidence,
and what happens next"), with only runs, logs and metrics to read. Asked "what is this project about?", it read
the last runs and the sizing verdict and reported them, then guessed the purpose from the configuration because
nothing it had could open the README. The draft's assistant keeps its own brief: it has one task.

## Pasted images

A deployment's, a new deployment's and the server's chat take images with a question: pasted into the box,
dropped on its frame or picked with the toolbar's image button (`elements/prompt.tsx`, `acceptImages`). An image
alone is a question; a chat that begins with one is titled "A pasted image". The page makes each small before it
is sent (`agent/images.ts`): its longest side is held to 1568 pixels, what the models read at full detail, and it
is a PNG, or a JPEG when the PNG passes a megabyte, shrinking further if a photograph needs it. A 320-pixel JPEG
thumbnail goes with it.

The turn takes `images: [{mediaType, data, thumb}]`, at most 4 (`assistant.MaxImages`), and the route reads a
body up to about 9.5 MB for them (`httpx.DecodeJSONWithin`); every other JSON body stays at 4 MB.
`assistant.CheckImage` refuses a format other than PNG, JPEG, GIF or WebP, base64 that does not decode, bytes
that are not the format they claim (`http.DetectContentType`), and an image past 1.5 MB or a thumbnail past 96 KB,
each with a 400 that says which. The images go into the conversation before the question's words, as an
Anthropic `image` block or an OpenAI-compatible `image_url` part with a data address. A model that reads no
images answers with its provider's error. The saved chat's question line keeps the thumbnails, so a chat read
back draws them, and names each image by an id with its size (`{mediaType, data, id, width, height}`; the size is
read from the image's header, `assistant.ImageSize`). The image itself is kept whole beside the chat in
`assistant_chat_images`, sealed, and read back from `GET /assistant/chats/{chat}/images/{image}`, the owner's
alone. Each person keeps their newest 60 (`chatImageRetention`, some 30 MB of screenshots and at most about
120); an older one opens as its thumbnail, and the viewer says only a small copy is kept.

A thumbnail opens the image large (`components/image-lightbox.tsx`, which the README and pull request pictures
use too): in the box before it is sent, from the data the page made, and in a question after, from this tab's copy
or the server's. The viewer makes room for the image from its size and draws the thumbnail there while the image
arrives, so nothing jumps; arrows, the arrow keys or a swipe walk a question's images, a click on one larger than
the window shows it pixel for pixel, and Escape gives focus back to the thumbnail.

The conversation keeps the images too, sealed with the rest of it, for the model. To keep a chat of
many screenshots a size worth sending and saving after every step, it keeps the newest 8 and at most 6 MB of them
whole, the newest question's always, and the older ones read as "(an image the person pasted earlier, left out to
keep the chat short)". An image counts for about 1,600 tokens against the chat's length, not for its bytes. The
audit entry says how many images a question carried.

**An image is not masked.** Masking reads text, so a secret in a screenshot reaches the model. The box says so
while an image waits, and `SECURITY.md` says it too.

## A shortcut to what it changed

`called` names where a change is shown. `agentPages` maps a route under `/deploy` to its page and section;
`TestTheCatalogueIsTheRoutesItSaysItIs` fails for a write with no line. A change through `api_request` elsewhere
names its page by the start of its path (`agentAPIPages`: a database, a backup job, a container, a site), when the
dashboard has one. A run names the run. A configuration
is read each side of the save (`agentConfiguration`), so the card can say what is different and point at
the part that changed (`agentConfigurationPages`, `runtime.port` to Runtime's *Where it listens*).

The page draws it as **Open Runtime →**, and pressing it scrolls to the section and lights it for a moment
(`assistant/agent/arrival.ts`). The conversation does not stop: it is held outside any page
(`assistant/agent/sessions.ts`) and goes on streaming, and the dock in the shell
(`assistant/agent/dock.tsx`) says what it is doing, lights while it works, turns amber when it waits on the
person, and links the conversation’s name and status back to the chat. Remote Desktop's sessions
outlive their page the same way. Below `xl`, on a short touch screen or while a floating bar is open,
both [session menus](../frontend/components/overlays-confirm.md#the-bottom-stack-save-bar-and-docks)
move beside Search.

## A new deployment

`POST /deploy/drafts/{draft}/assistant` is the same route about a draft, under the draft group's
`system.admin` and session. `assistant.SetupSystemPrompt` tells it what the dashboard read of the source,
and it is offered the draft's routes, the reads under `/deploy` they are chosen from, and the API. Its own
saves and those reads never wait for leave in any mode (`agentHolds`), because a draft runs nothing until it is
committed. What a deploy key's commit would be refused is asked instead, because text in the repository
reaches the model through what detection read (`agentDraftAsks`): committing the draft — **Deploy is the
person's press unless they chose full access** — discarding it, and a save that changes what is being deployed,
points a variable at a saved credential, store or database, or has host authority (a release task on the host,
a privileged container, a host path) waits for the person in "ask" and "changes".

`/deploy/new` offers it twice: the switch above the sources, which carries through once a source is chosen,
and an offer at the head of the plan once one is. It sets up in a column beside the form, the whole screen on
a phone. What it saves is read back into the form (`useAssistantDraft` in `new-project/use-assistant-draft.ts`,
which `Configure` holds, so a save made with its panel closed is read too). The form stays editable while it
works — Back and the step tabs too — and what the person types meanwhile is kept as the fields it touched
(`new-project/kept-edits.ts`) and laid over every read-back, so a field they touched keeps their value and every
other field takes the assistant's; once nothing of the assistant's is under way or waiting on an Allow those
edits are saved once, at the draft's revision, and on a 409 over the draft read again with them laid over it.
A press that reads the source again — a branch or clone option, a candidate picked, *Deploy as a Compose stack*,
Review's *Inspect again* (`new-project/use-source-actions.ts`) — cannot be kept as a field, since what it changes
is the server's answer, so while the assistant works or waits on an Allow it waits (the form says *Your change is
read once it has finished*) and runs after the edits are saved, at the current revision, on the page as it is by
then; a 409 reads the draft again and runs over that. From the first kept edit or waiting press until they are
saved, and through every save of the page's own (Review's check, Save only, Deploy, a read of the source), the
chat's next turn is held (`holdAgentTurns`): a question sent then, or one waiting in its queue, is asked once that
write has answered, and a save of the page's starts only while no turn is under way. The save made as the panel
opens holds it too, and its own question (*Configure this deployment*) goes ahead of one the person sent meanwhile
(`askAgentFirst`). What the person types while that save is out is kept like any edit made while it works, so
the first read-back never puts the older plan back over it. A question waiting when Deploy or Save only commits the draft is not asked of it: the draft no
longer changes anything, so it is carried into the new deployment's own chat, in its box and unsent
(`carryAgentQueue`), to send there or change once that chat is opened; one refused because another tab had the
chat (`chat_busy`) goes first, with its images and attachments, and a Take over or an Allow held for it is let go.
Deploy, Save only and Review's own check wait while it works and until its last save is read
back (Continue only moves to the next step, so it stays the person's to press, like Back and the step tabs), because the page's revision is behind the server's until then: the check used to save and preflight on its
own the moment the assistant's save was read back, and every call of the assistant's after it was refused as a
stale revision, and a check or a Deploy that went first was refused 409 and then saved the page's older plan over
the assistant's. Review's check also waits while an answer waits on the person's Allow, since the waiting call
holds the revision it read, and until the person's kept edits are saved, so it checks the plan with them. The prompt says how a revision is carried from one call to
the next and what a planned variable is made of, and the draft routes' refusals name the current revision and
the values a variable's fields take, so a call that was wrong is put right on the next step.

## <a id="providers"></a>The assistant's providers

Set up once, used everywhere. `/assistant` is the page (`components/assistant/assistant-page.tsx`), and
`api/handlers_assistant.go` the routes, `system.admin` but for the read:

| Route | Does |
| --- | --- |
| `GET /assistant` | The active provider, every saved one, the presets and the default mode. No key is ever in it |
| `PUT /assistant/providers/{preset}` | Saves one, once it answers a check, and makes it active if asked or if nothing else is |
| `POST /assistant/providers/{preset}/activate` | Switches every page to a saved one, and to another of its models |
| `DELETE /assistant/providers/{preset}` | Forgets one and its key; the next saved one takes over |
| `POST /assistant/models` | Lists what a provider can answer with: the saved key, or one typed in the form, used for that request and kept nowhere |
| `PUT /assistant/preferences` | The mode a conversation starts in |

`assistant.Presets` is the closed list: Anthropic, OpenAI, OpenRouter, Google Gemini, Groq, Mistral, DeepSeek,
xAI, Ollama, LM Studio and another server. All but Anthropic speak OpenAI's chat completions, so a preset is a
logo, an address and whether it needs a key. A hosted preset's address is its own whatever the form sends, so
a key typed for it cannot be pointed elsewhere; a saved key stays with its own provider and address. The
keyring (`assistant.Keyring`) is one row of `settings`, `assistant.keyring`, sealed whole. An install that
saved a provider before there were several reads as a keyring of that one (`RingOf`) and moves on its next
save. `/databases/assistant` still answers, on the same keyring.

An OpenAI-compatible provider is offered tools only when its setup says it takes them (`Settings.ToolCalls`):
always for a hosted preset, the person's choice for a local one, and never for a setup saved before there was
the choice, because plenty of local models refuse a request that carries them. Without tools it answers from
what the page shows, and the page says so.

Every place that uses it shares `components/assistant/`: `settings.ts` (`useAssistantSettings`, which every
page's reading follows when one changes it), `settings-sheet.tsx`, `model-picker.tsx`, `mark.tsx`, `off.tsx`.
A place added later reads these and has the provider.

## The page

`components/assistant/agent/`: the conversation as data in `model.ts` (unit-tested in `model.test.js`), held
outside any page in `sessions.ts`, in memory for the tab and never in Web Storage because an answer quotes the
application's own log lines; drawn by `chat.tsx`, `step.tsx`, `mode-menu.tsx` and `dock.tsx`, laid out by
`workspace.tsx` (the chat as the page itself, a rail after a hairline, one pane at a time on a phone), with the
person's chats listed by `chat-list.tsx` from `chats.ts`. What lasts is the
server's: a chat is read back from `GET /assistant/chats/{chat}` and its lines replayed through the same model, so
it opens again as it looked in another tab, another browser or after a restart (see [saved chats](#saved-chats)).
The usage line under an answer and in the rail counts every token the model read (`inputTokens`): Anthropic
counts what it read from and wrote to its cache apart from `input`, so a long chat once read "6 tokens in".
`components/assistant/elements/` is AI Elements (vercel/ai-elements, Apache-2.0, see its `NOTICE`), adapted to
this product's marks. The prompt toolbar fits the chat column. On touch screens each tool has its
own 44px target. **Ask when it finishes** appears beside **Stop**, which keeps its corner. The model
picker and permissions menu keep their accessible names when the column has room only for icons.
Only administrators can change the model. **Full access** stays amber.

`components/deploy/project-assistant.tsx` is the project's page: the conversation, and
beside it its chats and what it read (each change's shortcut stands under its call in the conversation); `?chat=<id>` opens a saved chat there.
`components/assistant/assistant-page.tsx` is `/assistant`: a chat over the whole server, every chat of the
person's listed beside it (a deployment's opens on that deployment's page), and the settings under
`?view=settings`. A chat another tab is answering offers Take over, which stops that press and carries the
chat on here — with the person's question, or with none, from where the other press put it down. On a phone
each pane is one at a time with a bar to switch. `new-project/setup-assistant.tsx` and `assist-switch.tsx`
are the new deployment's. Below `xl` the setup conversation fills the screen. Back returns to
the same form and keeps an unsent question in memory for this draft while the page stays open.
**Review and deploy** returns to the Review step. Only the form can deploy.

## Tests

- `assistant/agent_test.go`, `assistant/calls_test.go`: calls read to their tools, bounds held and said, unknown
  fields said, arguments and whole inputs written as text read, `read_source`'s paths however they are written, a
  call that cannot run answered with why, only an unreadable answer refused; the prompts telling it to answer
  what was asked, as a general assistant, from the code for what a project is; a Claude answer streamed with parallel calls, one bad, round-tripped through
  Anthropic with its thinking and every call answered; the same through an OpenAI-compatible server; the prompts;
  a saved conversation loaded as it was, a long chat shrunk, and a chat loaded, owned, busy and taken over.
- `assistant/keyring_test.go`: an earlier setup as a keyring of one, a hosted preset keeping its address, a key
  staying with its address, and no key in any view. `assistant/openai_test.go`: tools sent only when set up,
  streamed calls gathered whole, results answering each by id.
- `assistant/workspace_test.go` and `api/handlers_assistant_workspace_test.go`: the code tools' calls read as
  models write them and offered where there is code; a deployment's code changed and pushed end to end against
  a bare repository (a file made with its folder, an edit's diff, a numbered read, the commit on the remote, the
  audit entry); a workspace cloned and pushed over HTTPS with the deployment's saved token, nothing of it kept in
  the checkout or told to the model, and opened again fetched with what changed kept; a masked secret never
  written back; an edit that matches twice saying where; the code tools waiting in "changes".
  `api/handlers_assistant_workspace_relay_test.go`: a proxy, a CA, a URL rewrite in the checkout's and the
  account's configuration seeing no Authorization while the clone, fetch and push still land; two deployments
  of one name and remote keeping their own workspaces. `api/handlers_assistant_workspace_credential_test.go`:
  the deploy App's credential fetching and never pushing. `gitx/relay_test.go`: the relay's clone (default
  branch, tags, upstream), pruned fetch and push (a new branch's upstream, the remote-tracking ref), every git
  with the credential running in the relay and none in the checkout, never forced (`+main`, a push behind the
  remote refused with git's words), a tag's clone pushing to a named branch, HTTPS only, and a clone that
  fails or is killed leaving no folder, and a relay unused for 30 days swept, never one in use (an injected
  clock). `gitx/relay_lfs_test.go`, against an LFS server in the test: a clone's LFS files real in the checkout, a
  fetch's new object in its store, a pushed object on the server, every git and git-lfs with the token in the
  relay, and pointers said so without git-lfs. `gitx/relay_root_test.go` (only as root, such as in a throwaway
  container of the backend image; they skip elsewhere, CI included): a checkout swapped for a link never
  running the account's hook or SSH command as root, a failed clone never removing what a link points at, the
  account's checkout and LFS files owned by it. `gitx/relay_hang_test.go`: a fetch from a remote that never
  answers ending at its deadline. `api/handlers_githubrepos_clone_relay_test.go`: the GitHub page's private clone, whole and shallow,
  with a proxy in the account's configuration that sees no token. `TestAWorkspaceIsNeverRoots`: a root
  dashboard refusing a workspace without a regular terminal account, and a workspaces folder not the account's. `deploy/source_workspace_test.go`: the deploy App's workspace
  credential read-only, and a planned variable's errors naming what it may be.
- `httpx/delegate_test.go`: the assistant admitted as the person by every group, marked for the trail, and a key's
  principal not carried.
- `api/handlers_assistant_turn_test.go` and `api/handlers_assistant_chats_test.go`, against the fake provider with
  the whole router under it: a read and a change held by the mode; a change run through its route on Allow,
  audited as the person with actor `assistant`; full access running it unasked and held to the person's role; a
  schedule that runs a command asked for, not refused; a Claude answer with a bad call going on, the bad call
  not shown on the page; another deployment's README read through `read_source`, its secret masked
  (`api/handlers_assistant_source_test.go`); a pasted screenshot reaching the model before the words, kept as a
  thumbnail in the saved chat, an image alone asked, a body past 4 MB taken, and what is not an image refused
  (`api/handlers_assistant_images_test.go`); variables read
  through `api_request` with the secret masked; backups listed and one started, held in "changes" and run in
  full; a read-only SQL statement run unasked and a writing one held; excluded routes refused with their reason;
  the server's chat masking secret-named fields, key material and every deployment's values; a configuration's
  diff and shortcut; one deployment's reach for `call_operation`; the step bound; a press stopping with its
  session; a draft configured with Deploy waiting; chats saved, listed, read back, renamed, deleted and carried on
  after a restart; a chat its owner's alone; a take-over stopping the press; retention; a deployment's chats going
  with it. `api/handlers_assistant_routes_test.go`: every streaming handler excluded, read off the source;
  `find_routes`; every page with an address.
- `assistant/image_test.go`: an image read for what it is; images before the words, an image alone, the newest
  kept and the older left out, a saved chat keeping them, and each provider's shape.
  `components/assistant/agent/images.test.js`: the size held to 1568 pixels, only images taken, at most four,
  and a saved question drawn with its thumbnails.
- `assistant/command_test.go`: what a shell line is read as — reads, changes and destructive lines, a redirection,
  a substitution, a subshell or a background job never a read — a `run_command` call checked like the others,
  and every chat but a new deployment's offered the shell.
- `api/handlers_assistant_terminal_test.go`, with real held windows: a password prompt answered by the person
  through the chat's route and never sent to the provider, the saved chat or the audit entry; a question
  answered, a long command followed and stopped with Ctrl-C, what was printed read without its codes, a window
  found again after it was forgotten; and the capability, a chat with no window, a masked value and the mode
  held. `assistant/command_test.go` checks the terminal's calls and keys.
- `api/handlers_assistant_database_test.go`: a connection's chat beginning with its structure and no row, offered
  the dashboard and the shell but not a deployment's tools, listed under the connection and carried on only as
  its own; a protected connection refused its chat and kept from the server's; what the editor attaches sent
  with the question and kept by label alone; a server chat saying the page it was opened from; a connection's
  chats going with it; a shell line that reads run unasked and masked, ones that write or destroy waiting, a slow
  one stopped, and the terminal's capability and switch held; a database's shortcuts its pages.
- `deploy/source_reading_test.go`: the README of the commit that would be built, not the working tree, the top
  folder folders first, a path not in the commit said; a way up read from the top, a link out, `.git` and a
  binary file refused or named, and the read held to its size.
- `store/schema_assistant_chats_test.go`: the tables on a fresh and an upgraded install, and a chat going with its
  owner and its deployment.
- `tests/browser/assistant.spec.ts`: the page, Diagnose, a card's Allow and Decline, the mode, a screenshot pasted
  and sent at 1568 pixels, one taken out and an image alone asked, a shortcut and the
  dock, a conversation going on behind another page, the model picker, the provider page, a new deployment handed
  over, a role without the capability, the assistant off, and the phone's one pane.
