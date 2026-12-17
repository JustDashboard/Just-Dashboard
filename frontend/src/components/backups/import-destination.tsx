import { Field, FieldRow, FormNote } from "@/components/form"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { EMPTY_DESTINATION, type DestinationFields } from "@/components/backups/import-model"

/** A destination typed in: the kinds a job writes to, and the keys each takes. */
export function EnteredDestination({
  fields,
  onChange,
}: {
  fields: DestinationFields
  onChange: (fields: DestinationFields) => void
}) {
  const set = (patch: Partial<DestinationFields>) => onChange({ ...fields, ...patch })
  return (
    <div className="space-y-4">
      <Field label="Destination" htmlFor="import-kind">
        <Select
          value={fields.kind}
          onValueChange={(kind) =>
            set({
              kind: kind as DestinationFields["kind"],
              path: kind === "local" ? EMPTY_DESTINATION.path : "",
            })
          }
        >
          <SelectTrigger id="import-kind" size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="s3">Amazon S3 or any S3-compatible bucket</SelectItem>
            <SelectItem value="b2">Backblaze B2</SelectItem>
            <SelectItem value="sftp">An SFTP server</SelectItem>
            <SelectItem value="rclone">
              Google Drive, OneDrive, Dropbox, WebDAV and more, through rclone
            </SelectItem>
            <SelectItem value="local">A directory on this server</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      {fields.kind === "local" ? (
        <Field
          label="Directory"
          htmlFor="import-path"
          hint="Where the archives are: a disk moved here, or a copy of another server's directory."
        >
          <Input
            id="import-path"
            value={fields.path}
            onChange={(e) => set({ path: e.target.value })}
            className="font-mono text-body"
          />
        </Field>
      ) : fields.kind === "sftp" ? (
        <>
          <FieldRow>
            <Field label="Server" htmlFor="import-sftp-host">
              <Input
                id="import-sftp-host"
                value={fields.host}
                onChange={(e) => set({ host: e.target.value })}
                placeholder="backup.example.com"
                spellCheck={false}
              />
            </Field>
            <Field label="Port" htmlFor="import-sftp-port">
              <Input
                id="import-sftp-port"
                value={fields.port}
                onChange={(e) => set({ port: e.target.value.replace(/[^0-9]/g, "") })}
                inputMode="numeric"
              />
            </Field>
          </FieldRow>
          <FieldRow>
            <Field label="Account" htmlFor="import-sftp-user">
              <Input
                id="import-sftp-user"
                value={fields.username}
                onChange={(e) => set({ username: e.target.value })}
                spellCheck={false}
              />
            </Field>
            <Field
              label="Directory"
              htmlFor="import-sftp-path"
              hint="Under the account's home unless it starts with /."
            >
              <Input
                id="import-sftp-path"
                value={fields.path}
                onChange={(e) => set({ path: e.target.value })}
                className="font-mono text-body"
              />
            </Field>
          </FieldRow>
          <FieldRow>
            <Field
              label="Password"
              htmlFor="import-sftp-password"
              hint="A password, a key, or both."
            >
              <Input
                id="import-sftp-password"
                type="password"
                autoComplete="off"
                value={fields.password}
                onChange={(e) => set({ password: e.target.value })}
              />
            </Field>
            <Field
              label="Key passphrase"
              htmlFor="import-sftp-passphrase"
              hint="Only for a protected key."
            >
              <Input
                id="import-sftp-passphrase"
                type="password"
                autoComplete="off"
                value={fields.passphrase}
                onChange={(e) => set({ passphrase: e.target.value })}
              />
            </Field>
          </FieldRow>
          <Field label="Private key" htmlFor="import-sftp-key" hint="OpenSSH or PEM.">
            <Textarea
              id="import-sftp-key"
              autoComplete="off"
              value={fields.privateKey}
              onChange={(e) => set({ privateKey: e.target.value })}
              rows={3}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
          </Field>
        </>
      ) : fields.kind === "rclone" ? (
        <>
          <Field
            label="Remote configuration"
            htmlFor="import-rclone-config"
            hint="What rclone config show <name> prints, token included."
          >
            <Textarea
              id="import-rclone-config"
              autoComplete="off"
              value={fields.rcloneConfig}
              onChange={(e) => set({ rcloneConfig: e.target.value })}
              rows={5}
              spellCheck={false}
              className="font-mono text-xs"
              placeholder={'[gdrive]\ntype = drive\ntoken = {"access_token":"…"}'}
            />
          </Field>
          <Field
            label="Folder"
            htmlFor="import-rclone-path"
            hint="Inside the remote, where the archives are."
          >
            <Input
              id="import-rclone-path"
              value={fields.path}
              onChange={(e) => set({ path: e.target.value })}
              className="font-mono text-body"
            />
          </Field>
        </>
      ) : (
        <>
          <FieldRow>
            <Field label="Bucket" htmlFor="import-bucket">
              <Input
                id="import-bucket"
                value={fields.bucket}
                onChange={(e) => set({ bucket: e.target.value })}
              />
            </Field>
            <Field
              label="Prefix"
              htmlFor="import-prefix"
              hint="The folder inside the bucket the archives are in."
            >
              <Input
                id="import-prefix"
                value={fields.prefix}
                onChange={(e) => set({ prefix: e.target.value })}
              />
            </Field>
          </FieldRow>
          <FieldRow>
            <Field
              label="Endpoint"
              htmlFor="import-endpoint"
              hint={fields.kind === "b2" ? "From the bucket's details page." : "Blank for AWS."}
            >
              <Input
                id="import-endpoint"
                value={fields.endpoint}
                onChange={(e) => set({ endpoint: e.target.value })}
                placeholder={fields.kind === "b2" ? "s3.us-west-004.backblazeb2.com" : ""}
              />
            </Field>
            <Field label="Region" htmlFor="import-region">
              <Input
                id="import-region"
                value={fields.region}
                onChange={(e) => set({ region: e.target.value })}
                placeholder="us-east-1"
              />
            </Field>
          </FieldRow>
          <FieldRow>
            <Field label="Access key ID" htmlFor="import-access">
              <Input
                id="import-access"
                autoComplete="off"
                value={fields.accessKey}
                onChange={(e) => set({ accessKey: e.target.value })}
              />
            </Field>
            <Field label="Secret access key" htmlFor="import-secret">
              <Input
                id="import-secret"
                type="password"
                autoComplete="off"
                value={fields.secretKey}
                onChange={(e) => set({ secretKey: e.target.value })}
              />
            </Field>
          </FieldRow>
        </>
      )}
      <FormNote>
        The keys are used to read the destination and kept, sealed with this server&apos;s master
        key, only with a job an import makes. Nothing is written there.
      </FormNote>
    </div>
  )
}
