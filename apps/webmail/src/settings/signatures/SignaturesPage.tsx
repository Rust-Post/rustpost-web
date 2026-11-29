import { useLingui } from "@lingui/react/macro";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Typography from "@mui/material/Typography";
import type { Identity } from "@rustpost/jmap-client";
import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState } from "react";
import { jmap } from "../../api.ts";
import { useSession } from "../../auth/session.tsx";
import { RichEditor } from "../../compose/Editor.tsx";
import { htmlToText, isBlankHtml } from "../../compose/html.ts";
import { signatureHtml } from "../../compose/signature.ts";
import { announceIdentity } from "../../shell/identityEvents.ts";
import { Section } from "../Section.tsx";

/** One signature per sending address, saved on the server (`Identity/set`). */
export default function SignaturesPage() {
  const { t } = useLingui();
  const { me } = useSession();
  const [identities, setIdentities] = useState<Identity[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [identityId, setIdentityId] = useState<string | null>(null);
  const [html, setHtml] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const editorRef = useRef<Editor | null>(null);
  const labelId = useId();
  const signatureId = useId();

  useEffect(() => {
    let cancelled = false;
    jmap
      .call("Identity/get", { accountId: me.accountId, ids: null })
      .then((response) => {
        if (cancelled) return;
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

  const save = async () => {
    const value = editorRef.current?.getHTML() ?? html;
    const blank = isBlankHtml(value);
    const patch = { htmlSignature: blank ? "" : value, textSignature: blank ? "" : htmlToText(value) };
    setStatus("saving");
    try {
      const response = await jmap.call("Identity/set", { accountId: me.accountId, update: { [identity.id]: patch } });
      if (response.notUpdated?.[identity.id]) {
        setStatus("error");
        return;
      }
      const updated = { ...identity, ...patch };
      setIdentities(identities.map((candidate) => (candidate.id === identity.id ? updated : candidate)));
      announceIdentity(updated);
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
