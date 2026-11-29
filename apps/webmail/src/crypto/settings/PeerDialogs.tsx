import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { PeerKey } from "@rustpost/jmap-client";
import { useState } from "react";
import { cryptoErrorMessage } from "../errors.ts";
import { fromUtf8, toBase64 } from "../mime/bytes.ts";
import type { PgpKeyInfo } from "../protocol.ts";
import type { CryptoStore } from "../store.ts";
import { derFromText } from "../smime/x509base64.ts";
import { Fingerprint } from "../ui/Fingerprint.tsx";
import { FileButton, FormDialog, Note, readFile } from "./common.tsx";

/** Import public key (section 7.4): an OpenPGP key or an S/MIME certificate of a correspondent. */
export function ImportPeerDialog({ open, store, onClose }: { open: boolean; store: CryptoStore; onClose: () => void }) {
  const { t, i18n } = useLingui();
  const [text, setText] = useState("");
  const [found, setFound] = useState<{ type: "openpgp" | "smime"; publicKey: string; emails: string[]; fingerprint: string; info?: PgpKeyInfo } | null>(null);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const inspect = async (value: string | Uint8Array) => {
    setError(null);
    setFound(null);
    const asText = typeof value === "string" ? value : /-----BEGIN PGP/.test(fromUtf8(value.subarray(0, 64))) ? fromUtf8(value) : null;
    if (typeof value === "string") setText(value);
    try {
      if (asText !== null && /-----BEGIN PGP/.test(asText)) {
        const { keys } = await store.crypto.call("inspectOpenpgp", { data: asText });
        const key = keys[0];
        if (!key) throw new Error("no key");
        if (key.info.isPrivate) {
          setError(t`This is a secret key. Import it under “My OpenPGP keys”.`);
          return;
        }
        setFound({ type: "openpgp", publicKey: key.publicKey, emails: key.info.emails, fingerprint: key.info.fingerprint, info: key.info });
        setEmail(key.info.emails[0] ?? "");
        return;
      }
      const der = typeof value === "string" ? derFromText(value) : /-----BEGIN/.test(fromUtf8(value.subarray(0, 32))) ? derFromText(fromUtf8(value)) : value;
      try {
        const { info } = await store.crypto.call("inspectCertificate", { der });
        setFound({ type: "smime", publicKey: toBase64(der), emails: info.emails, fingerprint: info.fingerprint });
        setEmail(info.emails[0] ?? "");
      } catch {
        // Binary OpenPGP keys (.gpg).
        const { keys } = await store.crypto.call("inspectOpenpgp", { data: typeof value === "string" ? value : value });
        const key = keys[0];
        if (!key || key.info.isPrivate) throw new Error("no key");
        setFound({ type: "openpgp", publicKey: key.publicKey, emails: key.info.emails, fingerprint: key.info.fingerprint, info: key.info });
        setEmail(key.info.emails[0] ?? "");
      }
    } catch {
      if (typeof value !== "string" || value.trim()) setError(t`This isn't a key or certificate that can be read.`);
    }
  };

  const close = () => {
    setText("");
    setFound(null);
    setError(null);
    onClose();
  };

  const save = async () => {
    if (!found || !email) return;
    setBusy(true);
    try {
      await store.savePeer({ type: found.type, email, publicKey: found.publicKey, source: "import" });
      close();
    } catch (failure) {
      setError(i18n._(cryptoErrorMessage(failure)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      title={t`Import a public key`}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => void save()} disabled={!found || !email || busy}>
            {t`Import`}
          </Button>
        </>
      }
    >
      <Note>{t`An OpenPGP public key (.asc, .gpg) or an S/MIME certificate (.cer, .crt, .pem) of someone you write to.`}</Note>
      <FileButton accept=".asc,.gpg,.pgp,.key,.cer,.crt,.pem,.der" label={t`Choose a file`} onFile={(file) => void readFile(file).then(inspect)} />
      <TextField
        label={t`Or paste the key`}
        multiline
        minRows={4}
        maxRows={10}
        value={text}
        onChange={(event) => void inspect(event.target.value)}
        slotProps={{ htmlInput: { dir: "ltr", spellCheck: false, style: { fontFamily: "monospace", fontSize: 12 } } }}
      />
      {found && (
        <>
          <Typography variant="body2">
            {t`Fingerprint`}: <Fingerprint value={found.fingerprint} />
          </Typography>
          {found.emails.length === 0 ? (
            <Alert severity="error">{t`This key contains no address.`}</Alert>
          ) : (
            <TextField select label={t`Address`} value={email} onChange={(event) => setEmail(event.target.value)}>
              {found.emails.map((address) => (
                <MenuItem key={address} value={address} dir="ltr">
                  {address}
                </MenuItem>
              ))}
            </TextField>
          )}
        </>
      )}
      {error && <Alert severity="error">{error}</Alert>}
    </FormDialog>
  );
}

/** Mark as verified: the full fingerprint to compare (section 7.4). */
export function VerifyPeerDialog({ peer, onClose, onVerify }: { peer: PeerKey | null; onClose: () => void; onVerify: (peer: PeerKey) => void }) {
  const { t } = useLingui();
  return (
    <FormDialog
      open={Boolean(peer)}
      title={t`Mark as verified`}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t`Cancel`}</Button>
          <Button variant="contained" onClick={() => peer && onVerify(peer)}>
            {t`They match`}
          </Button>
        </>
      }
    >
      <Note>{t`Compare this with the fingerprint your correspondent gives you, for example by phone or in person.`}</Note>
      {peer && <Fingerprint value={peer.fingerprint} size={16} />}
    </FormDialog>
  );
}
