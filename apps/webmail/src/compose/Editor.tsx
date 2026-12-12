import { useLingui } from "@lingui/react/macro";
import FormatBoldIcon from "@mui/icons-material/FormatBold";
import FormatClearIcon from "@mui/icons-material/FormatClear";
import FormatItalicIcon from "@mui/icons-material/FormatItalic";
import FormatListBulletedIcon from "@mui/icons-material/FormatListBulleted";
import FormatListNumberedIcon from "@mui/icons-material/FormatListNumbered";
import FormatQuoteIcon from "@mui/icons-material/FormatQuote";
import FormatUnderlinedIcon from "@mui/icons-material/FormatUnderlined";
import LinkIcon from "@mui/icons-material/Link";
import RedoIcon from "@mui/icons-material/Redo";
import UndoIcon from "@mui/icons-material/Undo";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Popover from "@mui/material/Popover";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import { useTheme } from "@mui/material/styles";
import type { Editor } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SHORTCUT_KEYS } from "../mail/shortcuts.ts";
import { editorExtensions, FOCUS_END, FOCUS_START, LINK_PLACEHOLDER, MARKS, normalizeLink } from "./extensions.ts";
import { cleanPastedHtml } from "./html.ts";

export interface InsertedImage {
  src: string;
  cid: string;
}

export interface RichEditorProps {
  initialHtml: string;
  label: string;
  placeholder?: string;
  onChange: (html: string) => void;
  /** Pasted or dropped images: upload them and answer their previews. */
  onImages?: (files: File[]) => InsertedImage[];
  /** Other dropped files become attachments. */
  onFiles?: (files: File[]) => void;
  editorRef?: RefObject<Editor | null>;
  autoFocus?: boolean;
  minHeight?: number | string;
  /** Extra toolbar buttons (attach). */
  toolbarEnd?: ReactNode;
}

function filesOf(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []);
}

export function RichEditor({ initialHtml, label, placeholder, onChange, onImages, onFiles, editorRef, autoFocus, minHeight = 160, toolbarEnd }: RichEditorProps) {
  const theme = useTheme();
  const c = theme.m3;
  const callbacks = useRef({ onChange, onImages, onFiles });
  useEffect(() => {
    callbacks.current = { onChange, onImages, onFiles };
  });

  const editor = useEditor({
    extensions: editorExtensions(placeholder ?? ""),
    content: initialHtml,
    // TipTap's own <style> tag would break the page's CSP; the styles are below.
    injectCSS: false,
    autofocus: autoFocus ? FOCUS_START : false,
    editorProps: {
      attributes: { "aria-label": label, "aria-multiline": "true", role: "textbox" },
      transformPastedHTML: (html) => cleanPastedHtml(html),
      handlePaste: (view, event) => {
        const images = filesOf(event.clipboardData?.files).filter((file) => file.type.startsWith("image/"));
        if (images.length === 0 || !callbacks.current.onImages) return false;
        event.preventDefault();
        const inserted = callbacks.current.onImages(images);
        const type = view.state.schema.nodes.image;
        if (!type) return true;
        let tr = view.state.tr;
        for (const image of inserted) tr = tr.replaceSelectionWith(type.create(image), false);
        view.dispatch(tr);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = filesOf(event.dataTransfer?.files);
        if (files.length === 0) return false;
        event.preventDefault();
        const images = files.filter((file) => file.type.startsWith("image/"));
        const others = files.filter((file) => !file.type.startsWith("image/"));
        if (others.length > 0) callbacks.current.onFiles?.(others);
        const type = view.state.schema.nodes.image;
        if (images.length > 0 && callbacks.current.onImages && type) {
          const inserted = callbacks.current.onImages(images);
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
          let tr = view.state.tr;
          inserted.forEach((image, index) => {
            tr = tr.insert(at + index, type.create(image));
          });
          view.dispatch(tr);
        }
        return true;
      },
    },
    onUpdate: ({ editor: current, transaction }) => {
      // Without a change in it, the editor only tidied up the body on its own (a last empty paragraph, on focus).
      if (transaction.docChanged) callbacks.current.onChange(current.getHTML());
    },
  });

  useEffect(() => {
    if (editorRef) editorRef.current = editor;
  }, [editor, editorRef]);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
      <EditorToolbar editor={editor} end={toolbarEnd} />
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          px: 2,
          py: 1.5,
          cursor: "text",
          "& .ProseMirror": {
            position: "relative",
            outline: "none",
            minHeight,
            fontSize: 14.5,
            lineHeight: 1.55,
            color: c.onSurface,
            wordWrap: "break-word",
            whiteSpace: "break-spaces",
            fontVariantLigatures: "none",
          },
          "& .ProseMirror p": { my: 0, minHeight: "1.55em" },
          "& .ProseMirror ul, & .ProseMirror ol": { my: 0.5, paddingInlineStart: 3 },
          "& .ProseMirror blockquote": {
            mx: 0,
            my: 1,
            paddingInlineStart: 1.5,
            borderInlineStart: `3px solid ${c.outlineVariant}`,
            color: c.onSurfaceVariant,
          },
          "& .ProseMirror a": { color: c.primary },
          "& .ProseMirror img": { maxWidth: "100%", height: "auto", borderRadius: 1 },
          "& .ProseMirror img.ProseMirror-selectednode": { outline: `2px solid ${c.primary}` },
          "& .ProseMirror .rp-signature": { color: c.onSurfaceVariant, mt: 1 },
          "& .ProseMirror p.is-editor-empty:first-of-type::before": {
            content: "attr(data-placeholder)",
            color: c.onSurfaceVariant,
            opacity: 0.7,
            float: "inline-start",
            height: 0,
            pointerEvents: "none",
          },
          "& .ProseMirror-hideselection *::selection": { background: "transparent" },
          "& .ProseMirror-hideselection": { caretColor: "transparent" },
          "& img.ProseMirror-separator": { display: "inline !important", border: "none !important", margin: "0 !important", width: 0, height: 0 },
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) editor?.commands.focus(FOCUS_END);
        }}
      >
        <EditorContent editor={editor} />
      </Box>
    </Box>
  );
}

function ToolButton({ label, shortcut, icon, active, onClick, disabled }: { label: string; shortcut?: string; icon: ReactNode; active?: boolean; onClick: () => void; disabled?: boolean }) {
  const c = useTheme().m3;
  return (
    <Tooltip title={shortcut ? `${label} (${shortcut})` : label}>
      <span>
        <IconButton
          size="small"
          aria-label={label}
          aria-pressed={active === undefined ? undefined : active}
          disabled={disabled}
          // Keep the editor's selection: buttons must not take focus on mousedown.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
          sx={{ borderRadius: 2, color: active ? c.onSecondaryContainer : c.onSurfaceVariant, backgroundColor: active ? c.secondaryContainer : "transparent" }}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
}

export function EditorToolbar({ editor, end }: { editor: Editor | null; end?: ReactNode }) {
  const { t } = useLingui();
  const [linkAnchor, setLinkAnchor] = useState<HTMLElement | null>(null);
  const [href, setHref] = useState("");
  const linkButton = useRef<HTMLSpanElement>(null);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current
        ? {
            bold: current.isActive(MARKS.bold),
            italic: current.isActive(MARKS.italic),
            underline: current.isActive(MARKS.underline),
            bullet: current.isActive(MARKS.bulletList),
            ordered: current.isActive(MARKS.orderedList),
            quote: current.isActive(MARKS.blockquote),
            link: current.isActive(MARKS.link),
            canUndo: current.can().undo(),
            canRedo: current.can().redo(),
          }
        : null,
  });

  useEffect(() => {
    if (!editor) return;
    // Ctrl+K opens the link box, as in most editors.
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setHref((editor.getAttributes(MARKS.link).href as string | undefined) ?? "");
        setLinkAnchor(linkButton.current);
      }
    };
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [editor]);

  if (!editor || !state) return null;
  const chain = () => editor.chain().focus();

  const applyLink = () => {
    const url = normalizeLink(href);
    setLinkAnchor(null);
    if (!url) {
      chain().extendMarkRange(MARKS.link).unsetLink().run();
      return;
    }
    if (editor.state.selection.empty && !editor.isActive(MARKS.link)) {
      chain().insertContent({ type: MARKS.text, text: href.trim(), marks: [{ type: MARKS.link, attrs: { href: url } }] }).run();
    } else {
      chain().extendMarkRange(MARKS.link).setLink({ href: url }).run();
    }
  };

  return (
    <Box role="toolbar" aria-label={t`Formatting`} sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 0.25, px: 1, py: 0.5, borderBottom: 1, borderColor: "divider" }}>
      <ToolButton label={t`Bold`} shortcut={SHORTCUT_KEYS.bold} icon={<FormatBoldIcon fontSize="small" />} active={state.bold} onClick={() => chain().toggleBold().run()} />
      <ToolButton label={t`Italic`} shortcut={SHORTCUT_KEYS.italic} icon={<FormatItalicIcon fontSize="small" />} active={state.italic} onClick={() => chain().toggleItalic().run()} />
      <ToolButton label={t`Underline`} shortcut={SHORTCUT_KEYS.underline} icon={<FormatUnderlinedIcon fontSize="small" />} active={state.underline} onClick={() => chain().toggleUnderline().run()} />
      <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
      <ToolButton label={t`Bulleted list`} icon={<FormatListBulletedIcon fontSize="small" />} active={state.bullet} onClick={() => chain().toggleBulletList().run()} />
      <ToolButton label={t`Numbered list`} icon={<FormatListNumberedIcon fontSize="small" />} active={state.ordered} onClick={() => chain().toggleOrderedList().run()} />
      <ToolButton label={t`Quote`} icon={<FormatQuoteIcon fontSize="small" />} active={state.quote} onClick={() => chain().toggleBlockquote().run()} />
      <span ref={linkButton}>
        <ToolButton
          label={t`Link`}
          shortcut={SHORTCUT_KEYS.link}
          icon={<LinkIcon fontSize="small" />}
          active={state.link}
          onClick={() => {
            setHref((editor.getAttributes(MARKS.link).href as string | undefined) ?? "");
            setLinkAnchor(linkButton.current);
          }}
        />
      </span>
      <ToolButton label={t`Clear formatting`} icon={<FormatClearIcon fontSize="small" />} onClick={() => chain().unsetAllMarks().clearNodes().run()} />
      <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.75 }} />
      <ToolButton label={t`Undo`} shortcut={SHORTCUT_KEYS.undo} icon={<UndoIcon fontSize="small" />} disabled={!state.canUndo} onClick={() => chain().undo().run()} />
      <ToolButton label={t`Redo`} shortcut={SHORTCUT_KEYS.redo} icon={<RedoIcon fontSize="small" />} disabled={!state.canRedo} onClick={() => chain().redo().run()} />
      <Box sx={{ flex: 1 }} />
      {end}
      <Popover
        open={Boolean(linkAnchor)}
        anchorEl={linkAnchor}
        onClose={() => {
          setLinkAnchor(null);
          editor.commands.focus();
        }}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { sx: { p: 2, width: 340, borderRadius: 3 } } }}
      >
        <Box
          component="form"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink();
          }}
          sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
        >
          <TextField
            autoFocus
            size="small"
            label={t`Link address`}
            placeholder={LINK_PLACEHOLDER}
            value={href}
            onChange={(event) => setHref(event.target.value)}
            slotProps={{ htmlInput: { inputMode: "url", dir: "ltr" } }}
          />
          <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
            {state.link && (
              <Button
                onClick={() => {
                  setLinkAnchor(null);
                  chain().extendMarkRange(MARKS.link).unsetLink().run();
                }}
              >
                {t`Remove link`}
              </Button>
            )}
            <Button type="submit" variant="contained">
              {t`Apply`}
            </Button>
          </Box>
        </Box>
      </Popover>
    </Box>
  );
}
