import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import type { Identity } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { jmap } from "../../api.ts";
import { useSession } from "../../auth/session.tsx";
import { RichEditor } from "../../compose/Editor.tsx";
import { htmlToText, isBlankHtml } from "../../compose/html.ts";
import { signatureHtml } from "../../compose/signature.ts";
import { announceIdentity } from "../../shell/identityEvents.ts";
import { Section } from "../Section.tsx";

/** The server's limit on an identity's name, in characters. */
const MAX_NAME_CHARS = 256;

/**
 * The sender name and the signature of each sending address, saved on the
 * server (`Identity/set`). The address itself is the admin's to change.
 */
export default function SignaturesPage() {
  const { t } = useLingui();
  const { me } = useSession();
  const [identities, setIdentities] = useState<Identity[] | null>(null);
  // The latest list, for saves that finish after other changes: each one
  // merges only its own fields into it, so overlapping saves keep each other's.
  const latest = useRef<Identity[]>([]);
  const [failed, setFailed] = useState(false);
  const [identityId, setIdentityId] = useState<string | null>(null);
  const [html, setHtml] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const editorRef = useRef<Editor | null>(null);
  const labelId = useId();
  const signatureId = useId();
  const nameId = useId();

  useEffect(() => {
    let cancelled = false;
    jmap
      .call("Identity/get", { accountId: me.accountId, ids: null })
      .then((response) => {
        if (cancelled) return;
        latest.current = response.list;
        setIdentities(response.list);
        const first = response.list[0];
        if (first) {
          setIdentityId(first.id);
          setHtml(signatureHtml(first));
        }
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [me.accountId]);

  if (failed) return <Alert severity="error">{t`Your addresses could not be loaded. Try again later.`}</Alert>;
  if (!identities) return <CircularProgress size={24} aria-label={t`Loading`} />;
  if (identities.length === 0) return <Typography color="text.secondary">{t`Your account has no sending addresses.`}</Typography>;
  const identity = identities.find((candidate) => candidate.id === identityId) ?? identities[0]!;

  const pick = (id: string) => {
    const next = identities.find((candidate) => candidate.id === id);
    if (!next) return;
    setIdentityId(id);
    setHtml(signatureHtml(next));
    setStatus("idle");
  };

  /** Applies a saved patch locally and tells the mail module, so new messages use it at once. */
  const applied = (id: string, patch: Partial<Identity>) => {
    const current = latest.current.find((candidate) => candidate.id === id);
    if (!current) return;
    const updated = { ...current, ...patch };
    latest.current = latest.current.map((candidate) => (candidate.id === id ? updated : candidate));
    setIdentities(latest.current);
    announceIdentity(updated);
  };

  const save = async () => {
    const value = editorRef.current?.getHTML() ?? html;
    const blank = isBlankHtml(value);
    const patch = { htmlSignature: blank ? "" : value, textSignature: blank ? "" : htmlToText(value) };
    const id = identity.id;
    setStatus("saving");
    try {
      const response = await jmap.call("Identity/set", { accountId: me.accountId, update: { [id]: patch } });
      if (response.notUpdated?.[id]) {
        setStatus("error");
        return;
      }
      applied(id, patch);
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  };

  return (
    <>
      {identities.length > 1 && (
        <Section title={t`Address`} id={labelId}>
          <FormControl fullWidth>
            <Select value={identity.id} onChange={(event) => pick(event.target.value)} inputProps={{ "aria-labelledby": labelId }}>
              {identities.map((candidate) => (
                <MenuItem key={candidate.id} value={candidate.id}>
                  {candidate.name ? `${candidate.name} <${candidate.email}>` : candidate.email}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Section>
      )}
      <Section
        title={t`Sender name`}
        id={nameId}
        description={t`Recipients see this name next to ${identity.email}. Leave it empty to send with the address alone.`}
      >
        <SenderName key={identity.id} identity={identity} accountId={me.accountId} onSaved={(saved) => applied(identity.id, { name: saved })} />
      </Section>
      <Section
        title={t`Signature`}
        id={signatureId}
        description={t`Added to new messages, replies and forwards sent from ${identity.email}.`}
      >
        <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden", display: "flex", flexDirection: "column", height: 260 }}>
          <RichEditor
            key={identity.id}
            initialHtml={html}
            label={t`Signature for ${identity.email}`}
            placeholder={t`Write a signature`}
            editorRef={editorRef}
            minHeight={120}
            onChange={(value) => {
              setHtml(value);
              setStatus("idle");
            }}
          />
        </Paper>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2, mt: 2 }}>
          <Button variant="contained" onClick={() => void save()} disabled={status === "saving"}>
            {t`Save signature`}
          </Button>
          <Typography role="status" variant="body2" color={status === "error" ? "error" : "text.secondary"}>
            {status === "saved" ? t`Signature saved` : status === "error" ? t`The signature could not be saved.` : status === "saving" ? t`Saving…` : ""}
          </Typography>
        </Box>
      </Section>
    </>
  );
}

/** The name shown next to one address in the From field of the messages sent from it. */
function SenderName({ identity, accountId, onSaved }: { identity: Identity; accountId: string; onSaved: (name: string) => void }) {
  const { t } = useLingui();
  const [name, setName] = useState(identity.name);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const trimmed = name.trim();
  const tooLong = [...trimmed].length > MAX_NAME_CHARS;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (tooLong) return;
    setStatus("saving");
    try {
      const response = await jmap.call("Identity/set", { accountId, update: { [identity.id]: { name: trimmed } } });
      if (response.notUpdated?.[identity.id]) {
        setStatus("error");
        return;
      }
      onSaved(trimmed);
      setName(trimmed);
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  };

  return (
    <Box component="form" noValidate onSubmit={(event) => void save(event)} sx={{ display: "flex", alignItems: "flex-start", gap: 1.5, flexWrap: "wrap" }}>
      <TextField
        label={t`Name for ${identity.email}`}
        value={name}
        onChange={(event) => {
          // The server refuses control characters; a pasted line break is one.
          setName(event.target.value.replace(/\p{Cc}/gu, ""));
          setStatus("idle");
        }}
        error={tooLong}
        helperText={tooLong ? t`Use at most ${MAX_NAME_CHARS} characters.` : " "}
        disabled={status === "saving"}
        autoComplete="name"
        sx={{ flex: "1 1 260px" }}
      />
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, pt: 1 }}>
        <Button type="submit" variant="contained" disabled={status === "saving" || tooLong || trimmed === identity.name}>
          {t`Save name`}
        </Button>
        <Typography role="status" variant="body2" color={status === "error" ? "error" : "text.secondary"}>
          {status === "saved" ? t`Name saved` : status === "error" ? t`The name could not be saved.` : status === "saving" ? t`Saving…` : ""}
        </Typography>
      </Box>
    </Box>
  );
}
