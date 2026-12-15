import { memo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, Play } from "lucide-react";
import { store } from "../store";

type HastNode = { type: string; value?: string; children?: HastNode[]; properties?: { className?: unknown } };

function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  return node.value ?? (node.children ?? []).map(hastText).join("");
}

const SHELL: Record<string, true> = { bash: true, sh: true, zsh: true, shell: true, console: true, fish: true };
const OPENABLE: Record<string, true> = { "http:": true, "https:": true, "mailto:": true };

function openable(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    return OPENABLE[new URL(href).protocol] ? href : undefined;
  } catch {
    return undefined; // relative or malformed: nothing outside the app to open
  }
}

function CodeBlock({ lang, text, children }: { lang: string; text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => store.toast("error", "Could not copy to the clipboard."),
    );
  return (
    <div className="md-code">
      <div className="md-code-bar">
        <span className="md-code-lang">{lang || "text"}</span>
        {SHELL[lang] && (
          <button className="btn quiet sm" onClick={() => store.runInTerminal(text)} title="Paste and run this in the terminal pane">
            <Play size={14} strokeWidth={1.75} />
            Run in terminal
          </button>
        )}
        <button className="btn quiet sm" onClick={() => void copy()} aria-live="polite">
          {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

const components: Components = {
  // Following a link would navigate the app window away, so links open in the system browser.
  a: ({ href, children }) => {
    const url = openable(href);
    if (!url) return <span>{children}</span>;
    return (
      <a
        href={url}
        title={url}
        onClick={(e) => {
          e.preventDefault();
          void openUrl(url);
        }}
        onAuxClick={(e) => e.preventDefault()}
        draggable={false}
      >
        {children}
      </a>
    );
  },
  pre: ({ node, children }) => {
    const code = node?.children[0] as HastNode | undefined;
    const classes = (code?.properties?.className as string[] | undefined) ?? [];
    const lang = (classes.find((c) => c.startsWith("language-")) ?? "").slice("language-".length).toLowerCase();
    return (
      <CodeBlock lang={lang} text={hastText(code).replace(/\n$/, "")}>
        {children}
      </CodeBlock>
    );
  },
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: ({ src, alt }) => <img src={typeof src === "string" ? src : undefined} alt={alt ?? ""} loading="lazy" draggable={false} />,
};

const remarkPlugins: Options["remarkPlugins"] = [remarkGfm];
// detect stays off so unlabeled blocks stay plain; unknown labels only produce a file warning in v7.
const rehypePlugins: Options["rehypePlugins"] = [[rehypeHighlight, { detect: false }]];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md selectable">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
