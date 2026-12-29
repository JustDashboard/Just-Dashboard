package store

// The revision identifies a connection across master-key rotations. Replacing
// the credentials changes it even if the same provider account is used again.
const vmConnectionSchema = `
CREATE TABLE IF NOT EXISTS vm_connections (
  owner_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider        TEXT NOT NULL,
  revision        TEXT NOT NULL CHECK (revision <> ''),
  credentials_enc TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, provider)
);
`
