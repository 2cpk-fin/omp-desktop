import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, LogIn, LogOut, Plus, RotateCw, X } from "lucide-react";
import { store, useStore } from "../../store";
import { errorText } from "../../lib/ompCli";

type Provider = { id: string; name: string; available: boolean; authenticated: boolean };
type Account = { credentialId: number; provider: string; label: string; detail?: string; type?: string; active?: boolean };
type Note = { id: string; ok: boolean; text: ReactNode };

const OFFLINE = "omp is not running";
const UUID = /^account\s+([0-9a-f-]{8,})$/i;

/** Label once, detail only where it adds something, and the account id omp prints split off. */
function present(a: Account) {
  const org = /^(.*?)\s*\((.+)'s Organization\)$/.exec(a.label);
  const label = org && org[2] === org[1] ? org[1] : a.label;
  let uuid = "";
  const parts = (a.detail ?? "").split(/\s+·\s+/).filter((part) => {
    const m = UUID.exec(part);
    if (m) uuid = m[1];
    return !m && part !== "" && part !== label && part !== `${label}'s Organization`;
  });
  return { label, detail: parts.join(" · "), uuid };
}
const BUSY = "Another sign-in is in progress";

/** Settings section: signed-in providers as compact rows, sign in to more, sign out stored accounts. */
export function Accounts() {
  const s = useStore();
  const [providers, setProviders] = useState<Provider[]>();
  const [error, setError] = useState("");
  const [rev, setRev] = useState(0);
  const [signing, setSigning] = useState("");
  const [note, setNote] = useState<Note>();
  const [open, setOpen] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await store.call<{ providers: Provider[] }>({ type: "get_login_providers" });
      setProviders(d.providers);
      setRev((r) => r + 1);
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    if (s.connected) void load();
  }, [s.connected, load]);
  const changed = () => Promise.all([load(), store.refresh()]);

  const login = async (id: string) => {
    setSigning(id);
    setNote(undefined);
    try {
      // Resolves once the browser flow finishes; omp raises open_url and input requests the app already handles.
      await store.call({ type: "login", providerId: id });
      setNote({ id, ok: true, text: "Signed in." });
    } catch (e) {
      setNote({ id, ok: false, text: errorText(e) });
    }
    setSigning("");
    await changed();
  };

  const signedOut = (id: string, remaining: string) => {
    setNote({
      id,
      ok: true,
      text: remaining ? <>Still signed in through <span className="mono selectable">{remaining}</span>.</> : "No other credential signs this provider in.",
    });
    void changed();
  };

  const why = !s.connected ? OFFLINE : signing ? BUSY : undefined;
  const signedIn = providers?.filter((p) => p.authenticated) ?? [];
  const rest = providers?.filter((p) => !p.authenticated).toSorted((a, b) => Number(b.available) - Number(a.available)) ?? [];
  // A provider being signed in, or just signed out / failed, that has no row of its own.
  const extraId = signing || (note && !signedIn.some((p) => p.id === note.id) ? note.id : "");
  const extra = providers?.find((p) => p.id === extraId);
  const add = <AddProvider providers={rest} disabledReason={why} onPick={(id) => void login(id)} />;

  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">Accounts</h2>
        <p className="sp-blurb">The providers omp can use, and the accounts it signs in with.</p>
      </div>
      {!s.connected && (
        <p className="notice" role="status">
          omp is not running. Accounts can be changed once it starts.
        </p>
      )}
      {!providers && !error && s.connected && (
        <div className="sp-state">
          <span className="spinner sm" /> Loading providers…
        </div>
      )}
      {error && (
        <div className="sp-state">
          <span className="bad grow selectable">Could not list providers: {error}</span>
          <button className="btn sm" onClick={() => void load()} disabled={!s.connected} title={s.connected ? undefined : OFFLINE}>
            <RotateCw size={14} strokeWidth={1.75} /> Retry
          </button>
        </div>
      )}
      {providers?.length === 0 && <p className="sp-state">omp offers no sign-in providers.</p>}
      {!!providers?.length && (
        <section className="sp-group" aria-labelledby="acct-signed-in">
          <div className="sp-group-head acct-head">
            <h3 className="sp-group-title" id="acct-signed-in">Signed in</h3>
            {(signedIn.length > 0 || extra) && add}
          </div>
          {signedIn.length === 0 && !extra ? (
            <div className="sp-rows">
              <div className="empty-state">
                No provider is signed in.
                {add}
              </div>
            </div>
          ) : (
            <ul className="sp-rows">
              {signedIn.map((p) => (
                <ProviderRow
                  key={p.id}
                  provider={p}
                  rev={rev}
                  open={open === p.id}
                  onToggle={() => setOpen(open === p.id ? "" : p.id)}
                  signing={signing === p.id}
                  note={note?.id === p.id ? note : undefined}
                  disabledReason={why}
                  onLogin={() => void login(p.id)}
                  onSignedOut={(remaining) => signedOut(p.id, remaining)}
                />
              ))}
              {extra && (
                <li className="acct-item">
                  <div className="acct-row">
                    <span className={`dot${signing ? " busy" : ""}`} aria-hidden />
                    <span className="acct-name truncate" title={extra.name}>{extra.name}</span>
                    {signing ? (
                      <Waiting />
                    ) : (
                      <>
                        <span className={`acct-summary truncate selectable ${note?.ok ? "secondary" : "bad"}`} title={typeof note?.text === "string" ? note.text : undefined}>
                          {!note?.ok && "Sign-in failed: "}
                          {note?.text}
                        </span>
                        <button className="icon-btn sm" aria-label="Dismiss" title="Dismiss" onClick={() => setNote(undefined)}>
                          <X size={14} strokeWidth={1.75} />
                        </button>
                      </>
                    )}
                  </div>
                </li>
              )}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function Waiting() {
  return (
    <span className="acct-summary acct-waiting" role="status">
      <span className="spinner sm" aria-hidden /> Waiting for the browser sign-in
    </span>
  );
}

function ProviderRow(props: {
  provider: Provider;
  rev: number;
  open: boolean;
  onToggle: () => void;
  signing: boolean;
  note?: Note;
  disabledReason?: string;
  onLogin: () => void;
  onSignedOut: (remaining: string) => void;
}) {
  const { provider: p, open, signing, note, disabledReason } = props;
  const [accounts, setAccounts] = useState<Account[]>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<number>();
  const [busy, setBusy] = useState<number>();

  const load = useCallback(async () => {
    try {
      setAccounts((await store.call<{ accounts: Account[] }>({ type: "get_logout_accounts", providerId: p.id })).accounts);
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, [p.id]);
  useEffect(() => void load(), [load, props.rev]);

  const logout = async (a: Account) => {
    setBusy(a.credentialId);
    const r = await store.run<{ remainingSource?: string }>({ type: "logout", providerId: p.id, credentialId: a.credentialId });
    setBusy(undefined);
    setConfirm(undefined);
    if (r) store.toast("info", `Signed out ${a.label}`);
    await load();
    if (r) props.onSignedOut(r.remainingSource ?? "");
  };

  const summary = error
    ? "Could not list accounts"
    : !accounts
      ? "Loading…"
      : accounts.length === 0
        ? "From environment or config"
        : accounts.length === 1
          ? present(accounts[0]).label
          : `${accounts.length} accounts`;
  const panel = `acct-panel-${p.id}`;

  return (
    <li className="acct-item">
      <div className="acct-row">
        <span className={`dot ${signing ? "busy" : "ok"}`} aria-hidden />
        <span className="acct-name truncate" title={p.name}>{p.name}</span>
        {signing ? (
          <Waiting />
        ) : (
          <span className={`acct-summary truncate ${error ? "bad" : "muted"}`} title={summary}>{summary}</span>
        )}
        <button
          className="btn sm quiet"
          onClick={props.onLogin}
          disabled={!!disabledReason || !p.available}
          title={disabledReason ?? (p.available ? `Sign in to another ${p.name} account` : "This provider is not available in this build")}
        >
          <LogIn size={14} strokeWidth={1.75} /> Add account
        </button>
        <button
          className="icon-btn acct-toggle"
          aria-expanded={open}
          aria-controls={panel}
          aria-label={`${open ? "Hide" : "Show"} ${p.name} accounts`}
          title={`${open ? "Hide" : "Show"} stored accounts`}
          onClick={props.onToggle}
        >
          <ChevronDown size={16} strokeWidth={1.75} />
        </button>
      </div>
      {note && <p className={`acct-note selectable ${note.ok ? "secondary" : "bad"}`}>{note.text}</p>}
      {open && (
        <div className="acct-panel" id={panel}>
          {error && (
            <div className="acct-line">
              <span className="bad grow selectable">Could not list accounts: {error}</span>
              <button className="btn sm" onClick={() => void load()} disabled={!store.connected} title={store.connected ? undefined : OFFLINE}>
                <RotateCw size={14} strokeWidth={1.75} /> Retry
              </button>
            </div>
          )}
          {!accounts && !error && <p className="acct-line muted">Loading stored accounts…</p>}
          {accounts?.length === 0 && (
            <p className="acct-line muted">No stored accounts. Environment variables or config sign this provider in.</p>
          )}
          {accounts?.map((a, _, all) => {
            const v = present(a);
            const twin = all.some((b) => b !== a && present(b).label === v.label);
            return (
            <div key={a.credentialId} className="acct-account">
              <div className="acct-line" title={[a.label, a.detail].filter(Boolean).join("\n")}>
                <span className="acct-text grow">
                  <span className="acct-label truncate selectable">
                    {v.label}
                    {twin && v.uuid && <span className="mono muted"> {v.uuid.slice(0, 8)}</span>}
                  </span>
                  {v.detail && <span className="muted truncate selectable">{v.detail}</span>}
                </span>
                {a.active && <span className="badge ok">In use</span>}
                {confirm !== a.credentialId && (
                  <button
                    className="btn sm quiet"
                    onClick={() => setConfirm(a.credentialId)}
                    disabled={busy !== undefined || !store.connected}
                    title={store.connected ? undefined : OFFLINE}
                  >
                    Sign out
                  </button>
                )}
              </div>
              {confirm === a.credentialId && (
                <div className="acct-line acct-confirm" role="group" aria-label={`Confirm sign out of ${a.label}`}>
                  <span className="grow">Remove this account from omp?</span>
                  <button className="btn sm quiet" onClick={() => setConfirm(undefined)} disabled={busy !== undefined}>
                    Cancel
                  </button>
                  <button className="btn sm danger" onClick={() => void logout(a)} disabled={busy !== undefined || !store.connected} autoFocus>
                    {busy === a.credentialId ? <span className="spinner sm" /> : <LogOut size={14} strokeWidth={1.75} />} Sign out
                  </button>
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}
    </li>
  );
}

function AddProvider({ providers, disabledReason, onPick }: { providers: Provider[]; disabledReason?: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);

  const q = query.trim().toLowerCase();
  const shown = q ? providers.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)) : providers;
  const enabled = shown.filter((p) => p.available);
  const current = enabled[Math.min(active, enabled.length - 1)];

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery("");
    setActive(0);
    if (refocus) button.current?.focus();
  };
  const pick = (p: Provider) => {
    close(true);
    onPick(p.id);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (enabled.length) setActive((i) => (Math.min(i, enabled.length - 1) + (e.key === "ArrowDown" ? 1 : enabled.length - 1)) % enabled.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current) pick(current);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") close(false);
  };

  return (
    <span className="acct-add" data-esc-owner>
      <button
        ref={button}
        className="btn sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        disabled={!!disabledReason || providers.length === 0}
        title={disabledReason ?? (providers.length === 0 ? "Every provider is already signed in" : undefined)}
      >
        <Plus size={14} strokeWidth={1.75} /> Add provider
      </button>
      {open && (
        <>
          <div className="backdrop" onClick={() => close(false)} />
          <div className="popover acct-pop" onKeyDown={onKey}>
            <input
              className="input sm"
              autoFocus
              placeholder="Filter providers"
              aria-label="Filter providers"
              role="combobox"
              aria-expanded
              aria-controls="acct-provider-list"
              aria-activedescendant={current ? `acct-opt-${current.id}` : undefined}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
            />
            <ul className="menu acct-list" role="listbox" id="acct-provider-list" aria-label="Providers to sign in to">
              {shown.length === 0 && <li className="acct-line muted">No provider matches.</li>}
              {shown.map((p) => (
                <li
                  key={p.id}
                  id={`acct-opt-${p.id}`}
                  role="option"
                  aria-selected={p === current}
                  aria-disabled={!p.available}
                  className="menu-item acct-opt"
                  title={p.available ? undefined : "Not available in this build"}
                  onMouseMove={() => p.available && setActive(enabled.indexOf(p))}
                  onClick={() => p.available && pick(p)}
                >
                  <span className="truncate grow">{p.name}</span>
                  {!p.available && <span className="muted acct-reason">Not available in this build</span>}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </span>
  );
}
