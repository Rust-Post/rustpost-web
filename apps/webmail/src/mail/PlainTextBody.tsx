import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import { useTheme } from "@mui/material/styles";
import { Fragment, type ReactNode } from "react";

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']*[^\s<>"'.,;:!?)\]}»”]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;

/** Splits text into strings and safe links. Never produces HTML. */
export function linkify(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    const value = match[0];
    const start = match.index;
    if (start > last) nodes.push(text.slice(last, start));
    const isEmail = !/^(?:https?:\/\/|www\.)/i.test(value);
    const href = isEmail ? `mailto:${value}` : /^www\./i.test(value) ? `https://${value}` : value;
    nodes.push(
      <Link key={`${start}-${value}`} href={href} target="_blank" rel="noopener noreferrer" sx={{ overflowWrap: "anywhere" }}>
        {value}
      </Link>,
    );
    last = start + value.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** A plain-text body: text nodes and links only, quoted lines set apart. */
export function PlainTextBody({ text }: { text: string }) {
  const c = useTheme().m3;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return (
    <Box
      dir="auto"
      sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 15, lineHeight: 1.6, color: "text.primary", px: { xs: 2, md: 3 }, py: 2.5 }}
    >
      {lines.map((line, index) => {
        const quoted = /^\s*>/.test(line);
        return (
          <Fragment key={index}>
            {quoted ? (
              <Box component="span" sx={{ display: "block", color: c.onSurfaceVariant, borderInlineStart: `3px solid ${c.outlineVariant}`, paddingInlineStart: 1.5 }}>
                {linkify(line.replace(/^\s*>\s?/, "")) }
              </Box>
            ) : (
              <>
                {linkify(line)}
                {index < lines.length - 1 ? "\n" : null}
              </>
            )}
          </Fragment>
        );
      })}
    </Box>
  );
}
