import { useLingui } from "@lingui/react/macro";
import LockIcon from "@mui/icons-material/Lock";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import type { Email, EmailBodyPart } from "@rustpost/jmap-client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Attachments } from "../../mail/Attachments.tsx";
import { MessageBody } from "../../mail/MessageBody.tsx";
import { PlainTextBody } from "../../mail/PlainTextBody.tsx";
import { useToast } from "../../shell/toasts.tsx";
import { cryptoErrorMessage } from "../errors.ts";
import { requestEncryptionPage, useCryptoLoad, useCryptoStore } from "../hooks.ts";
import { toBase64 } from "../mime/bytes.ts";
import { CryptoError } from "../protocol.ts";
import { useCryptoState, useUnlockStatus, type CryptoStore } from "../store.ts";
import { Fingerprint } from "../ui/Fingerprint.tsx";
import { UnlockForm } from "../ui/Unlock.tsx";
import { bannerFor } from "./banner.ts";
import { cachedRead, storeRead } from "./cache.ts";
import { DetailsDialog, type DetailsActions } from "./DetailsDialog.tsx";
import { DOWNLOAD_FAILED, FILES, STALE_MARK, dataUrl } from "../shortcuts.ts";
import { failedReport } from "./failed.ts";
import type { ReadReport } from "./pipeline.ts";
import { SecurityBanner } from "./SecurityBanner.tsx";

function toDataUrl(type: string, data: Uint8Array): string {
  return dataUrl(type, toBase64(data));
}

function download(name: string, type: string, data: Uint8Array | string) {
  const url = URL.createObjectURL(new Blob([typeof data === "string" ? data : (data.slice() as Uint8Array<ArrayBuffer>)], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function fetchRaw(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`download failed: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function Panel({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  const c = useTheme().m3;
  return (
    <Box component="section" aria-label={title} sx={{ mx: { xs: 2, md: 3 }, my: 1, p: 2.5, borderRadius: 3, backgroundColor: c.surfaceContainerLow, border: `1px solid ${c.outlineVariant}`, display: "flex", flexDirection: "column", gap: 1.5, maxWidth: 720 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
        <Box aria-hidden sx={{ width: 40, height: 40, borderRadius: 2, backgroundColor: c.secondaryContainer, color: c.onSecondaryContainer, display: "grid", placeItems: "center", flexShrink: 0 }}>
          {icon}
        </Box>
        <Typography component="h3" sx={{ fontWeight: 700, fontSize: 16 }}>
          {title}
        </Typography>
      </Box>
      {children}
    </Box>
  );
}

/** Runs the reading pipeline for one message; re-runs when keys are unlocked. */
export function useProtectedRead(store: CryptoStore, email: Email, rawUrl: string | null) {
  const unlock = useUnlockStatus(store);
  const ready = useCryptoState(store, (state) => state.status);
  const [result, setResult] = useState<{ id: string; report: ReadReport } | null>(() => {
    const cached = cachedRead(email.id);
    return cached ? { id: email.id, report: cached } : null;
  });
  const [run, setRun] = useState(0);
  const unlockedKey = unlock.unlocked.join(",");
  const current = result?.id === email.id ? result.report : null;
  // Locked results wait for an unlock; decrypted ones go when the keys are locked again.
  const stale = !current || current.outcome === "locked" || (current.encrypted && unlock.unlocked.length === 0);
  const lastRun = useRef(0);

  useEffect(() => {
    if (!rawUrl || ready === "idle" || ready === "loading") return;
    if (!stale && run === lastRun.current) return;
    lastRun.current = run;
    let cancelled = false;
    void (async () => {
      try {
        if (email.security?.startsWith("smime") && store.getState().peersStatus === "idle") await store.loadPeers().catch(() => {});
        // The MIME code loads with the first protected message (section 7.1).
        const [{ readProtected }, { readDepsFor }, raw] = await Promise.all([import("./pipeline.ts"), import("./deps.ts"), fetchRaw(rawUrl)]);
        const report = await readProtected(raw, email, readDepsFor(store), { from: email.from?.[0]?.email ?? null });
        if (cancelled) return;
        if (report.outcome === "ok") storeRead(email.id, report);
        setResult({ id: email.id, report });
      } catch {
        if (!cancelled) setResult({ id: email.id, report: failedReport(DOWNLOAD_FAILED) });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Unlocking re-runs a locked result; `run` re-runs after a trust or lookup action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, email.id, rawUrl, ready, stale ? unlockedKey : STALE_MARK, run]);

  return { report: current, rerun: useCallback(() => setRun((value) => value + 1), []) };
}

/**
 * The body of a protected message (docs/crypto.md 7.3), in place of
 * `MessageBody`: the unlock panel, or the security banner with the decrypted
 * or verified content rendered through the existing path.
 */
export function ProtectedBody({ email, rawUrl, fallback }: { email: Email; rawUrl: string | null; fallback: ReactNode }) {
  const { t, i18n } = useLingui();
  const store = useCryptoStore();
  useCryptoLoad(store);
  const toast = useToast();
  const status = useCryptoState(store, (state) => state.status);
  const { report, rerun } = useProtectedRead(store, email, rawUrl);
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [usedCids, setUsedCids] = useState<Set<string>>(new Set());

  const urls = useMemo(() => {
    const map = new Map<string, string>();
    for (const part of report?.parts ?? []) {
      if (!part.part.blobId) continue;
      // Inline images become data: URLs (CSP allows them); downloads use object URLs.
      map.set(part.part.blobId, part.part.type.startsWith("image/") && part.part.cid ? toDataUrl(part.part.type, part.data) : URL.createObjectURL(new Blob([part.data.slice() as Uint8Array<ArrayBuffer>], { type: part.part.type })));
    }
    return map;
  }, [report]);
  useEffect(() => () => {
    for (const url of urls.values()) if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  }, [urls]);
  const urlFor = useCallback((part: EmailBodyPart) => (part.blobId ? (urls.get(part.blobId) ?? null) : null), [urls]);

  const signature = report?.signature ?? null;
  // Collect a verified S/MIME signer's certificate for replies (section 7.3).
  useEffect(() => {
    if (!signature || signature.type !== "smime" || signature.status !== "valid" || !signature.matchesFrom || !signature.certificateDer || !signature.signerAddress) return;
    if (store.getState().peers.some((peer) => peer.fingerprint === signature.fingerprint)) return;
    void store.savePeer({ type: "smime", email: signature.signerAddress, publicKey: toBase64(signature.certificateDer), chain: (signature.chain?.path.slice(1, -1) ?? []).map((entry) => toBase64(entry.der)), source: "smime" }).catch(() => {});
  }, [signature, store]);

  if (status === "unavailable" || status === "error") return <>{fallback}</>;
  if (!report) {
    return (
      <Box role="status" aria-label={t`Checking the message's protection`} sx={{ px: { xs: 2, md: 3 }, pb: 2 }}>
        <Skeleton variant="rounded" height={44} sx={{ mb: 1.5 }} />
        <Skeleton variant="rounded" height={180} />
      </Box>
    );
  }

  if (report.outcome === "plain") return <>{fallback}</>;

  if (report.outcome === "locked") {
    return (
      <Panel icon={<LockIcon />} title={t`This message is encrypted`}>
        <Typography variant="body2" color="text.secondary">
          {t`Enter your passphrase to read it. Your key stays in this browser.`}
        </Typography>
        <UnlockForm store={store} fingerprints={report.lockedKeys.map((fingerprint) => fingerprint.toUpperCase())} compact />
      </Panel>
    );
  }

  if (report.outcome === "noKey") {
    return (
      <Panel icon={<LockIcon />} title={t`This message was encrypted for keys you don't have here`}>
        {report.foreignKeyIds.length > 0 && (
          <Box component="ul" aria-label={t`Keys it was encrypted for`} sx={{ m: 0, paddingInlineStart: 2.5 }}>
            {report.foreignKeyIds.map((id) => (
              <li key={id}>
                <Fingerprint value={id} />
              </li>
            ))}
          </Box>
        )}
        <Box>
          <Button variant="outlined" onClick={() => requestEncryptionPage(report.type ?? undefined)}>
            {t`Import a key`}
          </Button>
        </Box>
      </Panel>
    );
  }

  const model = bannerFor(report);
  const act = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      toast(done);
      store.forgetLookups();
      rerun();
    } catch (error) {
      toast(i18n._(cryptoErrorMessage(error)));
    } finally {
      setBusy(false);
    }
  };
  const actions: DetailsActions = {};
  if (signature?.type === "openpgp" && signature.status === "valid" && !signature.verified && signature.publicKey && signature.signerAddress) {
    const peerKeyId = signature.peerKeyId;
    const address = signature.signerAddress;
    const publicKey = signature.publicKey;
    actions.markVerified = () =>
      void act(() => (peerKeyId ? store.verifyPeer(peerKeyId) : store.savePeer({ type: "openpgp", email: address, publicKey, source: "lookup", verified: true })), t`Key marked as verified`);
  }
  if (signature?.publicKey) {
    const publicKey = signature.publicKey;
    const file = FILES.publicKey((signature.fingerprint ?? signature.keyId ?? "").toUpperCase());
    actions.downloadKey = () => download(file.name, file.type, publicKey);
  }
  if (signature?.type === "smime" && signature.status === "untrusted" && signature.certificateDer && signature.signerAddress) {
    const der = signature.certificateDer;
    const address = signature.signerAddress;
    actions.trust = () => void act(() => store.savePeer({ type: "smime", email: address, publicKey: toBase64(der), source: "smime", verified: true }), t`Certificate trusted for ${address}`);
  }
  if (signature?.status === "unknownKey" && (signature.fingerprint || signature.keyId)) {
    const fingerprint = signature.fingerprint;
    actions.lookUp = () =>
      void act(async () => {
        const found = fingerprint ? (await store.lookupFingerprints([fingerprint])).flatMap((lookup) => lookup.candidates) : [];
        if (found.length === 0) throw new Error("notFound");
      }, t`Key found`).catch(() => toast(t`No key was found for this signature.`));
  }
  const bannerActions = (
    <>
      {actions.trust && signature?.signerAddress && (
        <Button size="small" variant="outlined" onClick={actions.trust} disabled={busy} sx={{ flexShrink: 0 }}>
          {t`Trust it for ${signature.signerAddress}`}
        </Button>
      )}
      {actions.lookUp && (
        <Button size="small" variant="outlined" onClick={actions.lookUp} disabled={busy} sx={{ flexShrink: 0 }}>
          {t`Look up key`}
        </Button>
      )}
    </>
  );
  const failureText = report.failure ? i18n._(cryptoErrorMessage(new CryptoError({ code: report.failure, message: report.failure }))) : null;
  const shown = report.email;
  const attachments = shown ? shown.attachments.filter((part) => !(part.cid && part.disposition !== "attachment" && usedCids.has(part.cid.replace(/^<|>$/g, "").toLowerCase()))) : [];

  return (
    <Box sx={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {model && <SecurityBanner model={model} reason={report.outcome === "failed" ? failureText : null} onDetails={() => setDetails(true)} actions={bannerActions} />}
      {shown && attachments.length > 0 && (
        <Box sx={{ px: { xs: 2, md: 3 }, mb: 1.5 }}>
          <Attachments parts={attachments} urlFor={urlFor} />
        </Box>
      )}
      {shown && <MessageBody email={shown} urlFor={urlFor} onUsedCids={setUsedCids} />}
      {report.unprotectedText.length > 0 && (
        <Box component="section" aria-label={t`Not part of the protected message`} sx={{ borderTop: 1, borderColor: "divider", mt: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 3, pt: 1.5 }}>
            {t`Not part of the protected message`}
          </Typography>
          {report.unprotectedText.map((text) => (
            <PlainTextBody key={text} text={text} />
          ))}
        </Box>
      )}
      <DetailsDialog open={details} report={report} model={model} onClose={() => setDetails(false)} actions={actions} busy={busy} />
    </Box>
  );
}
