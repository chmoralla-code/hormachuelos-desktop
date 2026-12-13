// The Connect screen: pick a provider, then pick how to connect it.
//
// This is the app's copy of a three-step connect flow, the same three the
// terminal version takes:
//
//  1. a searchable list of providers, each row saying whether it is connected;
//  2. that provider's methods - a browser sign-in, a key in the environment, a
//     key pasted here - with the key method always last;
//  3. the key field, a save, and a check against the provider itself.
//
// What a saved key is *for* matters, so the screen says it plainly: a key here
// belongs to the person who pasted it. It is kept in the OS keyring, never in a
// file, and a provider connected here puts its models in the model menu, where
// chats on them run on that key - billed by the provider, not by the plan.

import { api, type ApiKeyState, type CustomProvider, type ListedModel } from "../ipc";
import { contextLabel, HOUSE_PROVIDER } from "./models";
import { icon } from "./icons";
import { providerMark } from "./provider-logos";
import {
  connectMethods,
  connectProvider,
  CUSTOM_ADD_ID,
  envMethod,
  orderedConnectProviders,
  setCustomConnectProviders,
  type ConnectMethod,
  type ConnectProviderDef
} from "./connect-registry";
import "./connect.css";

export interface ConnectHooks {
  /** Signed in to a HORMACHUELOS account; the house row reports "signed in". */
  signedIn: () => boolean;
  /** The account's address, shown on the house row when signed in. */
  email: () => string;
  /** Runs the real sign-in (the device-code flow the whole app uses). */
  signIn: () => void;
  /** Opens a page in the user's browser. */
  openExternal: (url: string) => void;
  /** Switch the open chat to a model the new key reaches, once the screen closes. */
  useModel: (provider: string, model: string) => void;
}

/** Where each row's state is, read once per open and after every change. */
type States = Map<string, ApiKeyState | null>;

/**
 * Open the Connect screen. It builds its own modal, so nothing else has to know
 * about it; the promise resolves when it closes, true when a key was saved or
 * removed meanwhile. With `start`, it opens on that provider's methods.
 */
export function openConnectScreen(hooks: ConnectHooks, start?: string): Promise<boolean> {
  // A second press while the screen is up would stack another one on top.
  if (document.querySelector(".connect-modal")) return Promise.resolve(false);
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";

    const modal = document.createElement("div");
    modal.className = "modal connect-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Connect a provider");

    // ── the head: a title that changes with the step, and a close button ────
    const head = document.createElement("div");
    head.className = "connect-head";
    const titles = document.createElement("div");
    titles.className = "connect-titles";
    const title = document.createElement("div");
    title.className = "connect-title";
    const subtitle = document.createElement("div");
    subtitle.className = "connect-subtitle";
    titles.append(title, subtitle);
    const back = document.createElement("button");
    back.type = "button";
    back.className = "btn secondary connect-back";
    back.textContent = "Back";
    back.hidden = true;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "btn secondary connect-close";
    close.setAttribute("aria-label", "Close");
    close.appendChild(icon("x", 14));
    head.append(titles, back, close);
    modal.appendChild(head);

    // ── the body: whichever step is showing ────────────────────────────────
    const body = document.createElement("div");
    body.className = "connect-body";
    modal.appendChild(body);

    const foot = document.createElement("div");
    foot.className = "connect-foot";
    modal.appendChild(foot);

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const states: States = new Map();
    let step: "providers" | "methods" | "key" | "custom" | "models" = "providers";
    let chosen: ConnectProviderDef | null = null;
    let query = "";
    // True once a key was saved or removed, so the caller rebuilds the menu.
    let changed = false;

    const done = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(changed);
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (step === "providers") done();
      else if (step === "methods" || !chosen || chosen.id === CUSTOM_ADD_ID) showProviders();
      else showMethods(chosen);
    };
    document.addEventListener("keydown", onKey, true);

    close.addEventListener("click", done);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) done();
    });

    // ── reading the state of every row ─────────────────────────────────────
    //
    // One call per provider, in parallel, and a failure reads as "unknown"
    // rather than blocking the screen: a locked keyring must still let the list
    // draw, with each row saying it could not be read.

    async function readStates(): Promise<void> {
      try {
        setCustomConnectProviders(await api.customProviders());
      } catch {
        /* keep the hand-added rows already known */
      }
      const results = await Promise.all(
        orderedConnectProviders()
          .filter((provider) => provider.id !== CUSTOM_ADD_ID)
          .map(async (provider) => {
          try {
            return [provider.id, await api.apiKeyState(provider.id)] as const;
          } catch {
            return [provider.id, null] as const;
          }
        })
      );
      for (const [id, state] of results) states.set(id, state);
    }

    /** The words a row wears on the right, and the tone it wears them in. */
    function rowState(provider: ConnectProviderDef): { words: string; tone: string } {
      if (provider.id === "hormachuelos" && hooks.signedIn()) {
        return { words: hooks.email() || "signed in", tone: "ready" };
      }
      if (provider.id === CUSTOM_ADD_ID) return { words: "add your own", tone: "idle" };
      // A provider added by hand is connected by being there: many need no key.
      if (provider.custom) {
        return { words: states.get(provider.id)?.stored ? "key saved" : "added", tone: "ready" };
      }
      // Not read yet is "checking"; a read that failed is null.
      if (!states.has(provider.id)) return { words: "checking...", tone: "idle" };
      const state = states.get(provider.id);
      if (!state) return { words: "could not read", tone: "warn" };
      if (state.stored) return { words: "key saved", tone: "ready" };
      if (state.environment) return { words: state.envVar ?? "in environment", tone: "ready" };
      // Only the house row's runtime key is the user's account; any other
      // provider's is the app's own plumbing, not something the user connected.
      if (state.runtime && provider.id === HOUSE_PROVIDER) return { words: "from your account", tone: "ready" };
      return { words: "not connected", tone: "idle" };
    }

    // ── step 1: the provider list ──────────────────────────────────────────

    function showProviders() {
      step = "providers";
      chosen = null;
      back.hidden = true;
      title.textContent = "Connect a provider";
      subtitle.textContent = "Use your own account or key for a provider. Keys are kept in this PC's keyring.";

      body.textContent = "";
      const searchRow = document.createElement("label");
      searchRow.className = "connect-search";
      searchRow.appendChild(icon("search", 12));
      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "Search providers";
      search.setAttribute("aria-label", "Search providers");
      search.value = query;
      searchRow.appendChild(search);
      body.appendChild(searchRow);

      const list = document.createElement("div");
      list.className = "connect-list";
      list.setAttribute("role", "list");
      body.appendChild(list);

      const draw = () => {
        const needle = search.value.trim().toLowerCase();
        query = search.value;
        list.textContent = "";
        const rows = orderedConnectProviders().filter((provider) => {
          if (!needle) return true;
          return `${provider.name} ${provider.company} ${provider.blurb}`.toLowerCase().includes(needle);
        });
        if (!rows.length) {
          const empty = document.createElement("div");
          empty.className = "connect-empty";
          empty.textContent = "No provider matches that.";
          list.appendChild(empty);
          return;
        }
        for (const provider of rows) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "connect-row";
          row.setAttribute("role", "listitem");

          const mark = document.createElement("span");
          mark.className = "connect-mark";
          const art = providerMark(provider.company || provider.name);
          if (art) mark.innerHTML = art;
          else mark.appendChild(icon(provider.id === CUSTOM_ADD_ID ? "plus" : "zap", 14));

          const words = document.createElement("span");
          words.className = "connect-words";
          const name = document.createElement("span");
          name.className = "connect-name";
          name.textContent = provider.name;
          const blurb = document.createElement("span");
          blurb.className = "connect-blurb";
          blurb.textContent = provider.blurb;
          words.append(name, blurb);

          const state = rowState(provider);
          const badge = document.createElement("span");
          badge.className = `connect-state ${state.tone}`;
          badge.textContent = state.words;

          row.append(mark, words, badge);
          row.addEventListener("click", () => showMethods(provider));
          list.appendChild(row);
        }
      };

      search.addEventListener("input", draw);
      draw();
      search.focus();

      foot.textContent = "";
      const hint = document.createElement("span");
      hint.className = "connect-hint";
      hint.textContent = "Picking a provider shows every way it can be connected.";
      foot.appendChild(hint);
    }

    // ── step 2: how this provider is connected ────────────────────────────

    function showMethods(provider: ConnectProviderDef) {
      // The add row has one thing to do, so it goes straight to its form.
      if (provider.id === CUSTOM_ADD_ID) {
        showCustomForm(null);
        return;
      }
      step = "methods";
      chosen = provider;
      back.hidden = false;
      back.onclick = showProviders;
      title.textContent = provider.name;
      subtitle.textContent = provider.blurb;

      body.textContent = "";
      const list = document.createElement("div");
      list.className = "connect-list";
      body.appendChild(list);

      const state = states.get(provider.id);
      const env = envMethod(provider);

      // What the row already is, said once, above the choices.
      const now = document.createElement("div");
      now.className = "connect-now";
      if (provider.id === "hormachuelos" && hooks.signedIn()) {
        now.textContent = `Signed in as ${hooks.email() || "your account"}.`;
      } else if (provider.custom) {
        now.textContent = state?.stored
          ? `You added this one, at ${provider.custom.baseUrl}. Its key stays in the OS keyring.`
          : `You added this one, at ${provider.custom.baseUrl}, with no key.`;
      } else if (state?.stored) {
        now.textContent = "A key is saved on this PC. It stays in the OS keyring, never in a file.";
      } else if (state?.environment) {
        now.textContent = `${state.envVar} is already set in this app's environment, so nothing needs saving.`;
      } else if (state?.runtime && provider.id === HOUSE_PROVIDER) {
        now.textContent = "This PC has a key from your account for this provider.";
      } else {
        now.textContent = "Nothing is set up for this provider yet.";
      }
      list.appendChild(now);

      // The key method is always last: a sign-in or an existing variable is the
      // shorter path, and this is the order a connect flow uses too.
      for (const method of connectMethods(provider)) {
        list.appendChild(methodRow(provider, method, state));
      }

      // The environment method is not a button (there is nothing to press), but
      // it is worth showing so a user who set the variable knows it was seen.
      if (env && !state?.environment) {
        const note = document.createElement("div");
        note.className = "connect-env-note";
        note.textContent = `Tip: setting ${env.env} before opening the app works too, with nothing stored.`;
        list.appendChild(note);
      }
      if (provider.id === "hormachuelos" && hooks.signedIn()) {
        // Signing in again replaces the session; worth offering, since an
        // expired account is the one thing a key cannot fix.
        const again = document.createElement("button");
        again.type = "button";
        again.className = "btn secondary connect-row";
        again.textContent = "Sign in again";
        again.addEventListener("click", () => {
          hooks.signIn();
          done();
        });
        list.appendChild(again);
      }

      foot.textContent = "";
      const feedback = document.createElement("span");
      feedback.className = "connect-hint";
      const own = provider.id !== HOUSE_PROVIDER && (provider.custom || state?.stored || state?.environment);
      if (own) {
        // Asking for the model list is the check: it is what a chat needs.
        const check = document.createElement("button");
        check.type = "button";
        check.className = "btn secondary";
        check.textContent = "Check key";
        check.addEventListener("click", async () => {
          check.disabled = true;
          feedback.classList.remove("error");
          feedback.textContent = "Checking with the provider...";
          const result = await checkKey(provider.id);
          check.disabled = false;
          if (result.ok && result.models.length) {
            showModels(provider, result.models, result.words);
            return;
          }
          feedback.textContent = result.words;
          feedback.classList.toggle("error", !result.ok);
        });
        foot.appendChild(check);
      }
      if (provider.custom) {
        const forget = document.createElement("button");
        forget.type = "button";
        forget.className = "btn secondary";
        forget.textContent = "Remove provider";
        forget.addEventListener("click", async () => {
          forget.disabled = true;
          try {
            await api.removeCustomProvider(provider.id);
            changed = true;
            await readStates();
            showProviders();
          } catch (error) {
            feedback.textContent = `Could not remove: ${String(error)}`;
            feedback.classList.add("error");
            forget.disabled = false;
          }
        });
        foot.appendChild(forget);
      } else if (provider.id !== HOUSE_PROVIDER && state?.stored) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "btn secondary";
        remove.textContent = "Remove key";
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            await api.clearApiKey(provider.id);
            changed = true;
            await readStates();
            showMethods(provider);
          } catch (error) {
            feedback.textContent = `Could not remove: ${String(error)}`;
            feedback.classList.add("error");
            remove.disabled = false;
          }
        });
        foot.appendChild(remove);
      }
      if (provider.console) {
        const keys = document.createElement("button");
        keys.type = "button";
        keys.className = "btn secondary";
        keys.textContent = "Where do I get a key?";
        keys.addEventListener("click", () => hooks.openExternal(provider.console));
        foot.appendChild(keys);
      }
      foot.appendChild(feedback);
    }

    /**
     * Ask the provider for the models this key reaches. A key it refuses is
     * worth nothing kept, so the caller learns which kind of failure it was.
     */
    async function checkKey(
      id: string,
      candidate?: string
    ): Promise<{ ok: boolean; refused: boolean; words: string; models: ListedModel[] }> {
      try {
        const models = await api.providerModels(id, candidate);
        return {
          ok: true,
          refused: false,
          models,
          words: models.length
            ? `Works. ${models.length} model${models.length === 1 ? " is" : "s are"} in your model menu, under Your keys.`
            : "It answered, but it lists no models yet."
        };
      } catch (error) {
        const words = String(error);
        return { ok: false, refused: /refused this key/i.test(words), words, models: [] };
      }
    }

    /**
     * After a connect: the models it brought, or the methods step with how the
     * check went when there is nothing to list.
     */
    function afterConnect(
      provider: ConnectProviderDef,
      result: { ok: boolean; words: string; models: ListedModel[] },
      failed: string
    ) {
      if (result.ok && result.models.length) {
        showModels(provider, result.models, result.words);
        return;
      }
      showMethods(provider);
      // The methods step drew a fresh foot; say how the check went there.
      const hint = foot.querySelector<HTMLElement>(".connect-hint");
      if (hint) {
        hint.textContent = result.ok ? result.words : `${failed} ${result.words}`;
        hint.classList.toggle("error", !result.ok);
      }
    }

    /** One method row: what it does, and what clicking it will do. */
    function methodRow(
      provider: ConnectProviderDef,
      method: ConnectMethod,
      state: ApiKeyState | null | undefined
    ): HTMLElement {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "connect-row connect-method";

      const mark = document.createElement("span");
      mark.className = "connect-mark";
      mark.appendChild(icon(method.type === "oauth" ? "user" : method.type === "env" ? "terminal" : "shield", 14));

      const words = document.createElement("span");
      words.className = "connect-words";
      const name = document.createElement("span");
      name.className = "connect-name";
      name.textContent = labelFor(provider, method, state);
      const hint = document.createElement("span");
      hint.className = "connect-blurb";
      hint.textContent = method.hint ?? "";
      words.append(name, hint);

      row.append(mark, words);

      row.addEventListener("click", () => {
        // connectMethods leaves env methods out, so a row is a sign-in or a key.
        if (method.type === "oauth") {
          hooks.signIn();
          done();
          return;
        }
        if (provider.custom) showCustomForm(provider.custom);
        else showKey(provider);
      });

      return row;
    }

    /** The words for a method, made specific by what is already there. */
    function labelFor(
      _provider: ConnectProviderDef,
      method: ConnectMethod,
      state: ApiKeyState | null | undefined
    ): string {
      if (method.type === "oauth") return method.label;
      if (method.type === "env") return method.env ?? method.label;
      if (state?.stored) return "Replace the saved key";
      return method.label;
    }

    // ── step 3: the key field ─────────────────────────────────────────────

    function showKey(provider: ConnectProviderDef) {
      step = "key";
      back.hidden = false;
      back.onclick = () => showMethods(provider);
      title.textContent = provider.name;
      subtitle.textContent = "Paste the key. It goes straight into this PC's keyring.";

      body.textContent = "";
      const form = document.createElement("div");
      form.className = "connect-form";

      const field = document.createElement("input");
      field.type = "password";
      field.className = "connect-key-input";
      field.placeholder = connectMethods(provider)[0]?.placeholder ?? "Your API key";
      field.setAttribute("aria-label", "API key");
      field.autocomplete = "off";
      field.spellcheck = false;
      form.appendChild(field);

      const reveal = document.createElement("button");
      reveal.type = "button";
      reveal.className = "btn secondary connect-reveal";
      reveal.textContent = "Show";
      reveal.addEventListener("click", () => {
        const showing = field.type === "text";
        field.type = showing ? "password" : "text";
        reveal.textContent = showing ? "Show" : "Hide";
      });
      form.appendChild(reveal);

      const note = document.createElement("div");
      note.className = "connect-blurb connect-key-note";
      note.textContent =
        "Chats on this provider's models run on this key, billed by the provider - not by your plan. It never leaves this PC.";
      form.appendChild(note);

      body.appendChild(form);
      field.focus();

      foot.textContent = "";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "btn secondary";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => showMethods(provider));

      const save = document.createElement("button");
      save.type = "button";
      save.className = "btn primary";
      save.textContent = "Save key";
      const feedback = document.createElement("span");
      feedback.className = "connect-hint";

      let busy = false;
      const submit = async () => {
        if (busy) return;
        const value = field.value.trim();
        if (!value) {
          feedback.textContent = "Paste the key first.";
          feedback.classList.add("error");
          return;
        }
        busy = true;
        save.disabled = true;
        cancel.disabled = true;
        feedback.classList.remove("error");
        feedback.textContent = "Checking it with the provider...";
        try {
          // Checked before it is saved, so a refused key never replaces one
          // that works.
          const result = await checkKey(provider.id, value);
          if (result.refused) {
            feedback.textContent = `${result.words} Nothing was saved - check the key and paste it again.`;
            feedback.classList.add("error");
            return;
          }
          // Set before the save: closing the screen mid-save still rebuilds the menu.
          changed = true;
          await api.saveApiKey(provider.id, value);
          // Leave nothing of the secret in this page.
          field.value = "";
          await readStates();
          afterConnect(provider, result, "Saved, but it could not be checked:");
        } catch (error) {
          feedback.textContent = `Could not save: ${String(error)}`;
          feedback.classList.add("error");
        } finally {
          busy = false;
          save.disabled = false;
          cancel.disabled = false;
        }
      };

      save.addEventListener("click", () => void submit());
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") void submit();
      });

      foot.append(cancel, save, feedback);
    }

    // ── a provider added by hand: its name, address, key and models ───────

    function showCustomForm(entry: CustomProvider | null) {
      step = "custom";
      const editing = entry !== null;
      const row = editing ? connectProvider(entry.id) : connectProvider(CUSTOM_ADD_ID);
      chosen = row ?? null;
      back.hidden = false;
      back.onclick = () => (editing && row ? showMethods(row) : showProviders());
      title.textContent = editing ? entry.name : "Custom provider";
      subtitle.textContent =
        "Any server that speaks the OpenAI chat shape - a hosted one, or one running on this PC.";

      body.textContent = "";
      const form = document.createElement("div");
      form.className = "connect-form";

      const input = (label: string, type: string, placeholder: string, value = "") => {
        const wrap = document.createElement("label");
        wrap.className = "connect-field";
        const words = document.createElement("span");
        words.textContent = label;
        const box = document.createElement("input");
        box.type = type;
        box.className = "connect-key-input";
        box.placeholder = placeholder;
        box.value = value;
        box.autocomplete = "off";
        box.spellcheck = false;
        wrap.append(words, box);
        form.appendChild(wrap);
        return box;
      };
      const name = input("Name", "text", "My provider", entry?.name ?? "");
      name.maxLength = 40;
      const address = input("Address", "url", "https://api.example.com/v1", entry?.baseUrl ?? "");
      const stored = editing && states.get(entry.id)?.stored;
      const key = input(
        "API key",
        "password",
        stored ? "Leave empty to keep the saved key" : "Leave empty if it needs none"
      );
      const models = input(
        "Models",
        "text",
        "Optional: model ids, comma-separated, if it lists none",
        entry?.models.join(", ") ?? ""
      );

      const note = document.createElement("div");
      note.className = "connect-blurb connect-key-note";
      note.textContent =
        "Every model it lists joins your model menu under Your keys. The key stays in this PC's keyring.";
      form.appendChild(note);
      body.appendChild(form);
      (editing ? address : name).focus();

      foot.textContent = "";
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "btn secondary";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => back.click());
      const save = document.createElement("button");
      save.type = "button";
      save.className = "btn primary";
      save.textContent = editing ? "Save" : "Add provider";
      const feedback = document.createElement("span");
      feedback.className = "connect-hint";

      let busy = false;
      const submit = async () => {
        if (busy) return;
        const words = name.value.trim();
        const url = address.value.trim();
        const secret = key.value.trim();
        if (!words || !url) {
          feedback.textContent = !words ? "Give it a name first." : "Type its address first.";
          feedback.classList.add("error");
          return;
        }
        busy = true;
        save.disabled = true;
        cancel.disabled = true;
        feedback.classList.remove("error");
        feedback.textContent = "Saving...";
        try {
          const saved = await api.saveCustomProvider({
            id: entry?.id ?? "",
            name: words,
            baseUrl: url,
            models: models.value.split(/[,\n]/).map((id) => id.trim()).filter(Boolean)
          });
          changed = true;
          feedback.textContent = "Saved. Asking it for its models...";
          const result = await checkKey(saved.id, secret || undefined);
          if (result.refused) {
            // A new one the server refuses is worth nothing kept.
            if (!editing) await api.removeCustomProvider(saved.id).catch(() => {});
            feedback.textContent = `${result.words} ${
              editing ? "The saved key was kept" : "Nothing was kept"
            } - check the key and try again.`;
            feedback.classList.add("error");
            return;
          }
          if (secret) await api.saveApiKey(saved.id, secret);
          // Leave nothing of the secret in this page.
          key.value = "";
          await readStates();
          const added = connectProvider(saved.id);
          if (!added) {
            showProviders();
            return;
          }
          afterConnect(added, result, "Saved, but it could not be reached:");
        } catch (error) {
          feedback.textContent = `Could not save: ${String(error)}`;
          feedback.classList.add("error");
        } finally {
          busy = false;
          save.disabled = false;
          cancel.disabled = false;
        }
      };
      save.addEventListener("click", () => void submit());
      for (const box of [name, address, key, models]) {
        box.addEventListener("keydown", (event) => {
          if (event.key === "Enter") void submit();
        });
      }
      foot.append(cancel, save, feedback);
    }

    // ── what a connect brought: every model the provider lists ────────────

    function showModels(provider: ConnectProviderDef, models: ListedModel[], lead: string) {
      step = "models";
      chosen = provider;
      back.hidden = false;
      back.onclick = () => showMethods(provider);
      title.textContent = provider.name;
      subtitle.textContent = lead;

      body.textContent = "";
      // People connect a key to use it, and the house names from the same maker
      // (GPT 6.1 Terra beside an OpenAI key) stay on the plan - so the screen
      // ends on the key's own models, one click from the chat.
      const use = (model: ListedModel) => {
        hooks.useModel(provider.id, model.id);
        done();
      };
      const list = document.createElement("div");
      list.className = "connect-model-list";
      const draw = (needle: string) => {
        list.textContent = "";
        const shown = models.filter((model) =>
          `${model.label} ${model.id}`.toLowerCase().includes(needle)
        );
        for (const model of shown) {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "connect-model-row";
          row.title = `Chat on ${model.label} with your ${provider.name} key`;
          row.addEventListener("click", () => use(model));
          const label = document.createElement("span");
          label.className = "connect-model-name";
          label.textContent = model.label;
          row.appendChild(label);
          if (model.id !== model.label) {
            const id = document.createElement("span");
            id.className = "connect-model-id";
            id.textContent = model.id;
            row.appendChild(id);
          }
          const context = contextLabel(model.context);
          if (context) {
            const size = document.createElement("span");
            size.className = "connect-model-context";
            size.textContent = context;
            row.appendChild(size);
          }
          list.appendChild(row);
        }
        if (!shown.length) {
          const empty = document.createElement("div");
          empty.className = "connect-empty";
          empty.textContent = "No model matches that.";
          list.appendChild(empty);
        }
      };
      if (models.length > 8) {
        const searchRow = document.createElement("label");
        searchRow.className = "connect-search";
        searchRow.appendChild(icon("search", 12));
        const search = document.createElement("input");
        search.type = "search";
        search.placeholder = `Search ${models.length} models`;
        search.setAttribute("aria-label", "Search models");
        search.addEventListener("input", () => draw(search.value.trim().toLowerCase()));
        searchRow.appendChild(search);
        body.appendChild(searchRow);
      }
      body.appendChild(list);
      draw("");

      foot.textContent = "";
      const hint = document.createElement("span");
      hint.className = "connect-hint";
      hint.textContent = `Or click any model above. Chats on these use your ${provider.name} key, not your plan.`;
      // The provider lists its newest model first (`llm::listing`).
      const now = document.createElement("button");
      now.type = "button";
      now.className = "btn primary";
      now.textContent = `Use ${models[0].label} now`;
      now.addEventListener("click", () => use(models[0]));
      const finish = document.createElement("button");
      finish.type = "button";
      finish.className = "btn secondary";
      finish.textContent = "Done";
      finish.addEventListener("click", done);
      foot.append(now, finish, hint);
      now.focus();
    }

    // ── first draw ────────────────────────────────────────────────────────
    //
    // The list is drawn empty-backed and then repainted once the states land, so
    // a slow keyring never leaves the modal blank.

    void (async () => {
      const first = start ? connectProvider(start) : undefined;
      if (first) showMethods(first);
      else showProviders();
      await readStates();
      // A hand-added provider may only be known once its list was read.
      const late = !first && start ? connectProvider(start) : undefined;
      if (late) showMethods(late);
      else if (step === "providers") showProviders();
      else if (step === "methods" && chosen) showMethods(chosen);
    })();
  });
}
