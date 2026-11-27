import { useLingui } from "@lingui/react/macro";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopyOutlined";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import { useEffect, useRef, useState } from "react";

/** Writes text to the clipboard, with a fallback for non-secure contexts. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("copy failed");
}

/**
 * Copies a value. Icon-only by default (pass `label` for the accessible name,
 * e.g. "Copy value of MX record"); with `text` it shows a labelled button.
 */
export function CopyButton({
  value,
  label,
  text,
  onCopied,
  onFailed,
}: {
  value: string;
  label?: string;
  text?: string;
  onCopied?: () => void;
  onFailed?: () => void;
}) {
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await copyText(value);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
      onCopied?.();
    } catch {
      onFailed?.();
    }
  };

  const name = label ?? t`Copy`;
  const status = copied ? t`Copied` : name;
  if (text) {
    return (
      <Button onClick={() => void copy()} startIcon={copied ? <CheckIcon /> : <ContentCopyIcon />} aria-label={copied ? t`Copied` : undefined}>
        {copied ? t`Copied` : text}
      </Button>
    );
  }
  return (
    <Tooltip title={status}>
      <IconButton size="small" onClick={() => void copy()} aria-label={name}>
        {copied ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyIcon fontSize="small" />}
      </IconButton>
    </Tooltip>
  );
}
