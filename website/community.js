// Floating Discord-style Community, Announcements, Support & Feedback Hub.
// Connects to Supabase only when opened (plus one tiny idle badge check).

import { supabase, liveSession } from "./auth.js?v=7";
import {
  AVATAR_PALETTE,
  EMOJI_MAP,
  EMOJI_ORDER,
  ROLE_META,
  aggregateReactions,
  formatCountdown,
  formatExactTime,
  precheckMessage,
  shouldGroupMessage,
  tokenizeMessage,
} from "./community-utils.js?v=1";

(() => {
  if (document.querySelector(".ch-fab")) return;

  const SEEN_KEY = "horma-hub-seen-at";
  const CHANNEL_KEY = "horma-hub-channel";
  const CHANNEL_PAGE_SIZE = 50;

  const ICON_SVG = {
    megaphone:
      '<path d="M3 11v2a1 1 0 0 0 1 1h2l3.5 5H11l-1.5-5H12l7 3V7l-7 3H4a1 1 0 0 0-1 1Z" />',
    book:
      '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />',
    lifebuoy:
      '<circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="M4.9 4.9l4.2 4.2M14.9 14.9l4.2 4.2M19.1 4.9l-4.2 4.2M9.1 14.9l-4.2 4.2" />',
    lightbulb:
      '<path d="M9 18h6M10 22h4M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14" />',
    sparkles:
      '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" />',
    hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18" />',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgIcon(paths, size = 15, className = "") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.style.fill = "none";
    svg.style.stroke = "currentColor";
    svg.style.strokeWidth = "2";
    svg.style.strokeLinecap = "round";
    svg.style.strokeLinejoin = "round";
    if (className) svg.setAttribute("class", className);
    svg.innerHTML = paths;
    return svg;
  }

  function safeStorageGet(store, key) {
    try {
      return store.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(store, key, value) {
    try {
      store.setItem(key, value);
    } catch {
      /* Storage blocked */
    }
  }

  const state = {
    open: false,
    loaded: false,
    loading: false,
    channels: [],
    activeSlug: "",
    me: { signed_in: false, is_admin: false },
    liveAnnouncement: null,
    messagesByChannel: new Map(),
    hasMoreByChannel: new Map(),
    reactionsByChannel: new Map(),
    unreadChannels: new Set(),
    pinsOpen: false,
    replyTo: null,
    sending: false,
    cooldownUntil: new Map(),
    mutedUntilMs: 0,
    muteReason: "",
    noticeText: "",
    noticeUntilMs: 0,
    onlineCount: 1,
    realtimeChannel: null,
    presenceKey: "v-" + Math.random().toString(36).slice(2, 10),
    activePopoverMsgId: null,
    activePopoverKind: "",
    profileModalOpen: false,
    selectedColor: AVATAR_PALETTE[0],
  };

  // ── 1. Mount Floating Circle Launcher ──
  const fab = el("button", "ch-fab");
  fab.type = "button";
  fab.setAttribute("aria-label", "Open community, announcements, and support hub");
  fab.setAttribute("aria-expanded", "false");

  const icoChat = svgIcon(
    '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />',
    25,
    "ch-fab-ico-chat",
  );
  const icoClose = svgIcon('<path d="M18 6 6 18M6 6l12 12" />', 23, "ch-fab-ico-close");
  const fabBadge = el("span", "ch-fab-badge");
  fabBadge.hidden = true;
  fabBadge.setAttribute("aria-label", "New announcements");
  const fabTip = el("span", "ch-fab-tip", "Community & Support");
  fab.append(icoChat, icoClose, fabBadge, fabTip);
  document.body.appendChild(fab);

  // Lazy unread announcement badge check after idle so page load stays instant.
  setTimeout(async () => {
    if (state.open || document.hidden) return;
    try {
      const { data } = await supabase
        .from("community_messages")
        .select("created_at")
        .eq("channel_slug", "announcements")
        .order("created_at", { ascending: false })
        .limit(1);
      const latest = data && data[0] ? Date.parse(data[0].created_at) : 0;
      const seenAt = Date.parse(safeStorageGet(localStorage, SEEN_KEY) || "0") || 0;
      if (latest > seenAt && Date.now() - latest < 14 * 86_400_000) {
        fabBadge.hidden = false;
      }
    } catch {
      /* Ignore offline badge check */
    }
  }, 1800);

  // ── 2. Build Hub Panel DOM lazily on first open ──
  let dom = null;

  function ensurePanel() {
    if (dom) return dom;

    const panel = el("section", "ch-panel");
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Hormachuelos Community & Support Hub");

    // Sidebar
    const sidebar = el("aside", "ch-sidebar");
    const serverHead = el("div", "ch-server-head");
    const logo = el("img", "ch-server-logo");
    logo.src = "/assets/icon-96.png";
    logo.alt = "";
    const serverMeta = el("div", "ch-server-meta");
    const serverName = el("p", "ch-server-name", "HORMACHUELOS");
    const onlineRow = el("p", "ch-online-row");
    const onlineDot = el("span", "ch-online-dot");
    const onlineText = el("span", "ch-online-text", "1 online");
    onlineRow.append(onlineDot, onlineText);
    serverMeta.append(serverName, onlineRow);

    const sidebarClose = el("button", "ch-sidebar-close");
    sidebarClose.type = "button";
    sidebarClose.setAttribute("aria-label", "Close channels menu");
    sidebarClose.appendChild(svgIcon('<path d="M18 6 6 18M6 6l12 12" />', 16));
    sidebarHeadAppend();
    function sidebarHeadAppend() {
      serverHead.append(logo, serverMeta, sidebarClose);
    }

    const channelScroll = el("div", "ch-channel-scroll");

    const quickLinks = el("div", "ch-quick-links");
    for (const [label, href, external] of [
      ["Status", "status.html", false],
      ["Track Order", "track.html", false],
      ["Discord", "https://discord.gg/zM2YhnqbMq", true],
    ]) {
      const a = el("a", "", label);
      a.href = href;
      if (external) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      quickLinks.appendChild(a);
    }

    const userBar = el("div", "ch-user-bar");
    sidebar.append(serverHead, channelScroll, quickLinks, userBar);

    // Main column
    const main = el("div", "ch-main");
    const scrim = el("div", "ch-drawer-scrim");

    const header = el("header", "ch-header");
    const menuBtn = el("button", "ch-menu-btn");
    menuBtn.type = "button";
    menuBtn.setAttribute("aria-label", "Open channel list");
    menuBtn.appendChild(svgIcon('<path d="M4 7h16M4 12h16M4 17h16" />', 17));

    const headerTitle = el("div", "ch-header-title");
    const headerRow = el("div", "ch-header-row");
    const headerIcoWrap = el("span");
    const headerName = el("h2", "ch-header-name", "announcements");
    headerRow.append(headerIcoWrap, headerName);
    const headerDesc = el("p", "ch-header-desc", "");
    headerTitle.append(headerRow, headerDesc);

    const headerActions = el("div", "ch-header-actions");
    const slowmodePill = el("span", "ch-slowmode-pill");
    slowmodePill.hidden = true;

    const pinsBtn = el("button", "ch-icon-btn");
    pinsBtn.type = "button";
    pinsBtn.setAttribute("aria-label", "Pinned messages");
    pinsBtn.setAttribute("aria-expanded", "false");
    pinsBtn.title = "Pinned messages";
    pinsBtn.appendChild(
      svgIcon('<path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z" />', 17),
    );
    const pinCount = el("span", "ch-pin-count");
    pinCount.hidden = true;
    pinsBtn.appendChild(pinCount);

    const closeBtn = el("button", "ch-icon-btn ch-close-btn");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close hub");
    closeBtn.appendChild(svgIcon('<path d="M18 6 6 18M6 6l12 12" />', 18));

    headerActions.append(slowmodePill, pinsBtn, closeBtn);
    header.append(menuBtn, headerTitle, headerActions);

    const liveAnnounce = el("div", "ch-live-announce");
    liveAnnounce.hidden = true;

    const quickStrip = el("div", "ch-quick-strip");
    quickStrip.hidden = true;

    const pinsDrawer = el("div", "ch-pins-drawer");
    pinsDrawer.hidden = true;

    const messagesEl = el("div", "ch-messages");

    const composerWrap = el("div", "ch-composer-wrap");
    const replyBar = el("div", "ch-reply-bar");
    replyBar.hidden = true;
    const replyBarText = el("span");
    const replyCancel = el("button", "ch-reply-cancel", "✕");
    replyCancel.type = "button";
    replyCancel.setAttribute("aria-label", "Cancel reply");
    replyBar.append(replyBarText, replyCancel);

    const noticeBar = el("div", "ch-notice");
    noticeBar.hidden = true;
    noticeBar.setAttribute("role", "status");

    const composerBox = el("div", "ch-composer");
    const input = el("textarea", "ch-input");
    input.rows = 1;
    input.placeholder = "Write a message...";
    input.setAttribute("aria-label", "Message input");

    const composerFoot = el("div", "ch-composer-foot");
    const composerHint = el("span", "ch-composer-hint", "Enter to send · Shift+Enter for new line");
    const composerRight = el("div", "ch-composer-right");
    const charCount = el("span", "ch-char-count", "0/600");
    const sendBtn = el("button", "ch-send-btn", "Send");
    sendBtn.type = "button";
    composerRight.append(charCount, sendBtn);
    composerFoot.append(composerHint, composerRight);
    composerBox.append(input, composerFoot);

    const composerLocked = el("div", "ch-composer-locked");
    composerLocked.hidden = true;

    composerWrap.append(replyBar, noticeBar, composerBox, composerLocked);

    // Profile modal inside panel
    const profileBackdrop = el("div", "ch-modal-backdrop");
    profileBackdrop.hidden = true;
    const profileModal = el("div", "ch-modal");
    profileModal.setAttribute("role", "dialog");
    profileModal.setAttribute("aria-label", "Edit community profile");
    const profileTitle = el("h3", "", "Edit display profile");
    const profileSub = el("p", "ch-modal-sub", "Choose how your name and avatar appear in community chat.");
    const nameLabel = el("label", "ch-field-label", "Display name");
    nameLabel.setAttribute("for", "ch-profile-name");
    const nameInput = el("input", "ch-name-input");
    nameInput.id = "ch-profile-name";
    nameInput.type = "text";
    nameInput.maxLength = 24;
    const colorLabel = el("span", "ch-field-label", "Avatar color");
    const swatches = el("div", "ch-swatches");
    const modalErr = el("p", "ch-modal-err");
    modalErr.hidden = true;
    const modalActions = el("div", "ch-modal-actions");
    const modalCancel = el("button", "ch-btn-ghost", "Cancel");
    modalCancel.type = "button";
    const modalSave = el("button", "ch-btn-primary", "Save");
    modalSave.type = "button";
    modalActions.append(modalCancel, modalSave);
    profileModal.append(profileTitle, profileSub, nameLabel, nameInput, colorLabel, swatches, modalErr, modalActions);
    profileBackdrop.appendChild(profileModal);

    main.append(
      scrim,
      header,
      liveAnnounce,
      quickStrip,
      pinsDrawer,
      messagesEl,
      composerWrap,
      profileBackdrop,
    );

    panel.append(sidebar, main);
    document.body.appendChild(panel);

    dom = {
      panel,
      sidebar,
      scrim,
      onlineText,
      channelScroll,
      userBar,
      headerIcoWrap,
      headerName,
      headerDesc,
      slowmodePill,
      pinsBtn,
      pinCount,
      pinsDrawer,
      liveAnnounce,
      quickStrip,
      messagesEl,
      replyBar,
      replyBarText,
      replyCancel,
      noticeBar,
      composerBox,
      input,
      charCount,
      sendBtn,
      composerLocked,
      profileBackdrop,
      nameInput,
      swatches,
      modalErr,
      modalSave,
      modalCancel,
      menuBtn,
      sidebarClose,
      closeBtn,
    };

    // Event bindings
    closeBtn.addEventListener("click", closePanel);
    menuBtn.addEventListener("click", () => toggleSidebar(true));
    sidebarClose.addEventListener("click", () => toggleSidebar(false));
    scrim.addEventListener("click", () => toggleSidebar(false));

    pinsBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      state.pinsOpen = !state.pinsOpen;
      renderPinsDrawer();
    });

    replyCancel.addEventListener("click", () => {
      state.replyTo = null;
      renderComposer();
    });

    input.addEventListener("input", () => {
      autoGrowInput();
      updateCharCount();
    });

    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void handleSend();
      }
    });

    sendBtn.addEventListener("click", () => {
      void handleSend();
    });

    modalCancel.addEventListener("click", () => closeProfileModal());
    profileBackdrop.addEventListener("click", (ev) => {
      if (ev.target === profileBackdrop) closeProfileModal();
    });
    modalSave.addEventListener("click", () => {
      void saveProfile();
    });

    panel.addEventListener("click", () => {
      if (state.activePopoverMsgId !== null) {
        state.activePopoverMsgId = null;
        state.activePopoverKind = "";
        renderMessages({ keepScroll: true });
      }
      if (state.pinsOpen) {
        state.pinsOpen = false;
        renderPinsDrawer();
      }
    });

    pinsDrawer.addEventListener("click", (ev) => ev.stopPropagation());

    return dom;
  }

  function toggleSidebar(open) {
    if (!dom) return;
    dom.sidebar.classList.toggle("is-open", open);
    dom.scrim.classList.toggle("is-open", open);
  }

  function autoGrowInput() {
    if (!dom) return;
    dom.input.style.height = "auto";
    dom.input.style.height = Math.min(128, Math.max(22, dom.input.scrollHeight)) + "px";
  }

  function updateCharCount() {
    if (!dom) return;
    const maxLen = state.me.is_admin ? 2000 : 600;
    const len = dom.input.value.length;
    dom.charCount.textContent = `${len}/${maxLen}`;
    dom.charCount.classList.toggle("is-over", len > maxLen);
  }

  function showNotice(text, seconds = 6) {
    state.noticeText = text;
    state.noticeUntilMs = Date.now() + Math.max(2, seconds) * 1000;
    renderComposer();
  }

  function activeChannel() {
    return state.channels.find((c) => c.slug === state.activeSlug) || state.channels[0] || null;
  }

  // ── 3. Render Helpers (Strict textContent DOM creation) ──

  function renderUserBar() {
    if (!dom) return;
    dom.userBar.replaceChildren();
    if (!state.me.signed_in) {
      const av = el("div", "ch-avatar", "?");
      av.style.background = "#71717a";
      const meta = el("div", "ch-user-meta");
      meta.append(el("p", "ch-user-name", "Guest visitor"), el("p", "ch-user-sub", "Read-only mode"));
      const btn = el("a", "ch-login-pill", "Log in");
      btn.href = "login.html";
      dom.userBar.append(av, meta, btn);
      return;
    }

    const name = state.me.display_name || "Member";
    const av = el("div", "ch-avatar", name.slice(0, 1).toUpperCase());
    av.style.background = state.me.avatar_color || AVATAR_PALETTE[0];

    const meta = el("div", "ch-user-meta");
    meta.appendChild(el("p", "ch-user-name", name));
    const sub = el("p", "ch-user-sub");
    const roleInfo = ROLE_META[state.me.role];
    if (roleInfo) {
      sub.appendChild(el("span", `ch-role ${roleInfo.cls}`, roleInfo.label));
    } else {
      sub.textContent = "Member";
    }
    meta.appendChild(sub);

    const editBtn = el("button", "ch-user-edit");
    editBtn.type = "button";
    editBtn.title = "Edit display name & color";
    editBtn.setAttribute("aria-label", "Edit display name & color");
    editBtn.appendChild(svgIcon('<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />', 14));
    editBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openProfileModal();
    });

    dom.userBar.append(av, meta, editBtn);
  }

  function renderChannels() {
    if (!dom) return;
    dom.channelScroll.replaceChildren();
    let lastCategory = "";
    for (const ch of state.channels) {
      if (ch.category !== lastCategory) {
        lastCategory = ch.category;
        dom.channelScroll.appendChild(el("p", "ch-cat", ch.category));
      }
      const btn = el("button", "ch-chan" + (ch.slug === state.activeSlug ? " is-active" : ""));
      btn.type = "button";
      btn.appendChild(svgIcon(ICON_SVG[ch.icon] || ICON_SVG.hash, 15, "ch-chan-ico"));
      btn.appendChild(el("span", "ch-chan-name", ch.name));
      if (ch.admin_only) {
        btn.appendChild(
          svgIcon('<rect width="14" height="11" x="5" y="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />', 12, "ch-chan-lock"),
        );
      }
      const dot = el("span", "ch-chan-dot");
      dot.hidden = !state.unreadChannels.has(ch.slug);
      btn.appendChild(dot);

      btn.addEventListener("click", () => {
        void selectChannel(ch.slug);
        toggleSidebar(false);
      });
      dom.channelScroll.appendChild(btn);
    }
  }

  function renderHeaderAndBanners() {
    if (!dom) return;
    const ch = activeChannel();
    if (!ch) return;

    dom.headerIcoWrap.replaceChildren(svgIcon(ICON_SVG[ch.icon] || ICON_SVG.hash, 16));
    dom.headerName.textContent = ch.name;
    dom.headerDesc.textContent = ch.description;

    if (!state.me.is_admin && ch.slowmode_seconds > 0) {
      dom.slowmodePill.textContent = `Slowmode ${ch.slowmode_seconds}s`;
      dom.slowmodePill.hidden = false;
    } else {
      dom.slowmodePill.hidden = true;
    }

    const msgs = state.messagesByChannel.get(ch.slug) || [];
    const pins = msgs.filter((m) => m.pinned && !m.deleted_at);
    dom.pinCount.textContent = String(pins.length);
    dom.pinCount.hidden = pins.length === 0;

    // Live announcement banner inside #announcements
    const ann = state.liveAnnouncement;
    if (ch.slug === "announcements" && ann && ann.active && ann.message) {
      dom.liveAnnounce.replaceChildren();
      if (ann.badge) dom.liveAnnounce.appendChild(el("span", "ch-live-badge", ann.badge));
      dom.liveAnnounce.appendChild(el("span", "ch-live-text", ann.message));
      if (ann.link_url && /^https?:\/\//i.test(ann.link_url)) {
        const link = el("a", "ch-live-link", ann.link_label || "Open");
        link.href = ann.link_url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        dom.liveAnnounce.appendChild(link);
      }
      dom.liveAnnounce.hidden = false;
    } else {
      dom.liveAnnounce.hidden = true;
    }

    // Channel quick-action pills for #support and #help-faq
    const strips = {
      support: [
        ["Track QR Ph Order", "track.html", false],
        ["Service Status", "status.html", false],
        ["Plans & Usage", "plans.html", false],
      ],
      "help-faq": [
        ["Official Discord", "https://discord.gg/zM2YhnqbMq", true],
        ["Telegram Support", "https://t.me/cyrhielmoralla", true],
        ["Email Support", "mailto:cyrhiel2020@gmail.com", false],
      ],
    };
    const items = strips[ch.slug];
    if (items) {
      dom.quickStrip.replaceChildren();
      for (const [label, href, ext] of items) {
        const a = el("a", "ch-strip-pill", label);
        a.href = href;
        if (ext) {
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        }
        dom.quickStrip.appendChild(a);
      }
      dom.quickStrip.hidden = false;
    } else {
      dom.quickStrip.hidden = true;
    }

    renderPinsDrawer();
  }

  function renderPinsDrawer() {
    if (!dom) return;
    dom.pinsBtn.setAttribute("aria-expanded", String(state.pinsOpen));
    dom.pinsDrawer.hidden = !state.pinsOpen;
    if (!state.pinsOpen) return;

    const ch = activeChannel();
    const msgs = (ch ? state.messagesByChannel.get(ch.slug) : []) || [];
    const pins = msgs.filter((m) => m.pinned && !m.deleted_at).slice().reverse();

    dom.pinsDrawer.replaceChildren();
    const head = el("div", "ch-pins-head");
    head.appendChild(el("span", "", `Pinned messages (${pins.length})`));
    const close = el("button", "ch-reply-cancel", "✕");
    close.type = "button";
    close.addEventListener("click", () => {
      state.pinsOpen = false;
      renderPinsDrawer();
    });
    head.appendChild(close);
    dom.pinsDrawer.appendChild(head);

    if (!pins.length) {
      dom.pinsDrawer.appendChild(el("p", "ch-modal-sub", "No pinned messages in this channel yet."));
      return;
    }

    for (const msg of pins) {
      const item = el("div", "ch-pin-item");
      const iHead = el("div", "ch-pin-item-head");
      iHead.append(el("span", "", msg.author_name), el("span", "ch-msg-time", formatExactTime(msg.created_at)));
      item.append(iHead, el("div", "ch-pin-item-body", msg.body));
      item.addEventListener("click", () => {
        state.pinsOpen = false;
        renderPinsDrawer();
        jumpToMessage(msg.id);
      });
      dom.pinsDrawer.appendChild(item);
    }
  }

  function renderTokenBody(container, text) {
    const tokens = tokenizeMessage(text);
    for (const tok of tokens) {
      if (tok.type === "break") {
        container.appendChild(document.createElement("br"));
      } else if (tok.type === "code") {
        container.appendChild(el("code", "", tok.value));
      } else if (tok.type === "link") {
        const a = el("a", "", tok.value);
        a.href = tok.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        container.appendChild(a);
      } else {
        container.appendChild(document.createTextNode(tok.value));
      }
    }
  }

  function jumpToMessage(id) {
    if (!dom) return;
    const node = dom.messagesEl.querySelector(`[data-msg-id="${id}"]`);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    node.classList.add("is-highlight");
    setTimeout(() => node.classList.remove("is-highlight"), 1400);
  }

  function renderMessages({ keepScroll = false, forceBottom = false } = {}) {
    if (!dom) return;
    const ch = activeChannel();
    if (!ch) return;

    const list = dom.messagesEl;
    const wasNearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
    const prevTop = list.scrollTop;

    const msgs = (state.messagesByChannel.get(ch.slug) || []).filter((m) => !m.deleted_at);
    const reactions = aggregateReactions(
      state.reactionsByChannel.get(ch.slug) || [],
      state.me.user_id || "",
    );

    list.replaceChildren();

    if (state.hasMoreByChannel.get(ch.slug)) {
      const more = el("button", "ch-load-more", "Load earlier messages");
      more.type = "button";
      more.addEventListener("click", () => {
        void loadOlderMessages(ch.slug);
      });
      list.appendChild(more);
    }

    if (msgs.length === 0) {
      list.appendChild(el("p", "ch-empty", `No messages in #${ch.name} yet.`));
      return;
    }

    let prev = null;
    for (const msg of msgs) {
      const grouped = shouldGroupMessage(prev, msg);
      prev = msg;

      const isMenuOpen = state.activePopoverMsgId === msg.id;
      const row = el(
        "article",
        "ch-msg" + (grouped ? " is-grouped" : "") + (isMenuOpen ? " is-menu-open" : ""),
      );
      row.dataset.msgId = String(msg.id);

      const gutter = el("div", "ch-msg-gutter");
      if (grouped) {
        const dt = new Date(msg.created_at);
        const mini = Number.isNaN(dt.getTime())
          ? ""
          : dt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
        gutter.appendChild(el("span", "ch-mini-time", mini));
      } else {
        const av = el("div", "ch-avatar", String(msg.author_name || "?").slice(0, 1).toUpperCase());
        av.style.background = msg.avatar_color || "#ea580c";
        gutter.appendChild(av);
      }

      const col = el("div", "ch-msg-col");

      if (msg.reply_preview && msg.reply_preview.author_name) {
        const ref = el("div", "ch-reply-ref");
        ref.append(
          el("span", "ch-reply-ref-author", `↳ ${msg.reply_preview.author_name}:`),
          el("span", "ch-reply-ref-text", msg.reply_preview.body_snippet || ""),
        );
        ref.addEventListener("click", () => {
          if (msg.reply_to_id) jumpToMessage(msg.reply_to_id);
        });
        col.appendChild(ref);
      }

      if (!grouped) {
        const head = el("div", "ch-msg-head");
        head.appendChild(el("span", "ch-msg-author", msg.author_name));
        const rMeta = ROLE_META[msg.author_role];
        if (rMeta) head.appendChild(el("span", `ch-role ${rMeta.cls}`, rMeta.label));
        head.appendChild(el("span", "ch-msg-time", formatExactTime(msg.created_at)));
        if (msg.pinned) head.appendChild(el("span", "ch-pin-tag", "PINNED"));
        col.appendChild(head);
      }

      const bodyEl = el("div", "ch-msg-body");
      renderTokenBody(bodyEl, msg.body);
      col.appendChild(bodyEl);

      const msgReacts = reactions.get(msg.id) || [];
      if (msgReacts.length > 0) {
        const reactRow = el("div", "ch-reactions");
        for (const r of msgReacts) {
          const pill = el("button", "ch-react-pill" + (r.mine ? " is-mine" : ""));
          pill.type = "button";
          pill.append(el("span", "", r.glyph), el("span", "", String(r.count)));
          pill.addEventListener("click", () => {
            void toggleReaction(msg.id, r.emoji);
          });
          reactRow.appendChild(pill);
        }
        col.appendChild(reactRow);
      }

      // Hover actions (Reply, React, Admin Pin/Mute, Owner/Admin Delete)
      const actions = el("div", "ch-msg-actions");
      if (state.me.signed_in && (!ch.admin_only || state.me.is_admin)) {
        const replyBtn = el("button", "ch-act-btn", "Reply");
        replyBtn.type = "button";
        replyBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          state.replyTo = msg;
          renderComposer();
          dom.input.focus();
        });
        actions.appendChild(replyBtn);
      }

      if (state.me.signed_in) {
        const reactBtn = el("button", "ch-act-btn", "React");
        reactBtn.type = "button";
        reactBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (state.activePopoverMsgId === msg.id && state.activePopoverKind === "emoji") {
            state.activePopoverMsgId = null;
            state.activePopoverKind = "";
          } else {
            state.activePopoverMsgId = msg.id;
            state.activePopoverKind = "emoji";
          }
          renderMessages({ keepScroll: true });
        });
        actions.appendChild(reactBtn);
      }

      if (state.me.is_admin) {
        const pinBtn = el("button", "ch-act-btn", msg.pinned ? "Unpin" : "Pin");
        pinBtn.type = "button";
        pinBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void pinMessage(msg.id, !msg.pinned);
        });
        actions.appendChild(pinBtn);

        if (msg.user_id && msg.author_role !== "admin" && msg.author_role !== "system") {
          const muteBtn = el("button", "ch-act-btn", "Mute");
          muteBtn.type = "button";
          muteBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (state.activePopoverMsgId === msg.id && state.activePopoverKind === "mute") {
              state.activePopoverMsgId = null;
              state.activePopoverKind = "";
            } else {
              state.activePopoverMsgId = msg.id;
              state.activePopoverKind = "mute";
            }
            renderMessages({ keepScroll: true });
          });
          actions.appendChild(muteBtn);
        }
      }

      if (state.me.signed_in && (state.me.is_admin || msg.user_id === state.me.user_id)) {
        const delBtn = el("button", "ch-act-btn is-danger", "Delete");
        delBtn.type = "button";
        delBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void deleteMessage(msg.id);
        });
        actions.appendChild(delBtn);
      }

      if (actions.children.length > 0) row.appendChild(actions);

      if (isMenuOpen && state.activePopoverKind === "emoji") {
        const pop = el("div", "ch-emoji-popover");
        pop.addEventListener("click", (ev) => ev.stopPropagation());
        for (const key of EMOJI_ORDER) {
          const b = el("button", "ch-emoji-choice", EMOJI_MAP[key]);
          b.type = "button";
          b.addEventListener("click", () => {
            state.activePopoverMsgId = null;
            state.activePopoverKind = "";
            void toggleReaction(msg.id, key);
          });
          pop.appendChild(b);
        }
        row.appendChild(pop);
      } else if (isMenuOpen && state.activePopoverKind === "mute") {
        const pop = el("div", "ch-mute-popover");
        pop.addEventListener("click", (ev) => ev.stopPropagation());
        for (const [label, mins] of [
          ["Mute 10 min", 10],
          ["Mute 1 hour", 60],
          ["Mute 24 hours", 1440],
        ]) {
          const b = el("button", "ch-mute-choice", label);
          b.type = "button";
          b.addEventListener("click", () => {
            state.activePopoverMsgId = null;
            state.activePopoverKind = "";
            void muteUser(msg.user_id, mins, msg.author_name);
          });
          pop.appendChild(b);
        }
        row.appendChild(pop);
      }

      row.append(gutter, col);
      list.appendChild(row);
    }

    if (forceBottom || (!keepScroll && wasNearBottom)) {
      list.scrollTop = list.scrollHeight;
    } else if (keepScroll) {
      list.scrollTop = prevTop;
    }
  }

  function renderComposer() {
    if (!dom) return;
    const ch = activeChannel();
    const now = Date.now();

    if (state.replyTo && (!ch || state.replyTo.channel_slug === ch.slug)) {
      const snippet = String(state.replyTo.body || "").replace(/\s+/g, " ").slice(0, 70);
      dom.replyBarText.textContent = `Replying to ${state.replyTo.author_name}: ${snippet}`;
      dom.replyBar.hidden = false;
    } else {
      dom.replyBar.hidden = true;
    }

    if (state.noticeText && state.noticeUntilMs > now) {
      dom.noticeBar.textContent = state.noticeText;
      dom.noticeBar.hidden = false;
    } else {
      dom.noticeBar.hidden = true;
    }

    if (!state.me.signed_in) {
      dom.composerBox.hidden = true;
      dom.composerLocked.replaceChildren(
        el("span", "", "Log in with your Hormachuelos account to chat, ask for support, or share feedback."),
      );
      const loginLink = el("a", "ch-login-pill", "Log in");
      loginLink.href = "login.html";
      dom.composerLocked.appendChild(loginLink);
      dom.composerLocked.hidden = false;
      return;
    }

    if (ch && ch.admin_only && !state.me.is_admin) {
      dom.composerBox.hidden = true;
      dom.composerLocked.replaceChildren(
        el("span", "", `Only Hormachuelos admins can post in #${ch.name}.`),
      );
      dom.composerLocked.hidden = false;
      return;
    }

    if (!state.me.is_admin && state.mutedUntilMs > now) {
      const remain = Math.ceil((state.mutedUntilMs - now) / 1000);
      dom.composerBox.hidden = true;
      dom.composerLocked.replaceChildren(
        el(
          "span",
          "",
          `${state.muteReason || "Temporarily timed out"} — you can chat again in ${formatCountdown(remain)}.`,
        ),
      );
      dom.composerLocked.hidden = false;
      return;
    }

    dom.composerLocked.hidden = true;
    dom.composerBox.hidden = false;
    dom.input.placeholder = ch ? `Message #${ch.name}...` : "Write a message...";
    updateCharCount();

    const cooldownEnd = ch ? state.cooldownUntil.get(ch.slug) || 0 : 0;
    const waitSec = !state.me.is_admin && cooldownEnd > now ? Math.ceil((cooldownEnd - now) / 1000) : 0;

    if (state.sending) {
      dom.sendBtn.disabled = true;
      dom.sendBtn.textContent = "Sending...";
    } else if (waitSec > 0) {
      dom.sendBtn.disabled = true;
      dom.sendBtn.textContent = `Wait ${formatCountdown(waitSec)}`;
    } else {
      dom.sendBtn.disabled = false;
      dom.sendBtn.textContent = "Send";
    }
  }

  // Tick every second while open to keep slowmode / mute countdowns live.
  setInterval(() => {
    if (!state.open || !state.loaded || !dom) return;
    const now = Date.now();
    const ch = activeChannel();
    const hasCooldown = ch && (state.cooldownUntil.get(ch.slug) || 0) > now;
    const hasMute = state.mutedUntilMs > now;
    const hasNotice = state.noticeUntilMs > now;
    if (hasCooldown || hasMute || (state.noticeText && !hasNotice)) {
      renderComposer();
    }
  }, 1000);

  // ── 4. Data Loading & Supabase Realtime ──

  async function refreshIdentity() {
    await liveSession().catch(() => null);
    const { data, error } = await supabase.rpc("community_me");
    if (!error && data) {
      state.me = data;
      state.mutedUntilMs = data.muted_until ? Date.parse(data.muted_until) || 0 : 0;
      state.muteReason = data.mute_reason || "";
    } else {
      state.me = { signed_in: false, is_admin: false };
      state.mutedUntilMs = 0;
    }
    renderUserBar();
    renderComposer();
  }

  async function loadChannelMessages(slug, { forceBottom = true } = {}) {
    const { data: msgs, error } = await supabase
      .from("community_messages")
      .select("id, channel_slug, user_id, author_name, author_role, avatar_color, body, reply_to_id, reply_preview, pinned, created_at")
      .eq("channel_slug", slug)
      .order("created_at", { ascending: false })
      .limit(CHANNEL_PAGE_SIZE);

    if (error) return;
    const chronological = (msgs || []).slice().reverse();
    state.messagesByChannel.set(slug, chronological);
    state.hasMoreByChannel.set(slug, (msgs || []).length >= CHANNEL_PAGE_SIZE);

    const ids = chronological.map((m) => m.id);
    if (ids.length > 0) {
      const { data: reacts } = await supabase
        .from("community_reactions")
        .select("message_id, user_id, emoji")
        .in("message_id", ids);
      state.reactionsByChannel.set(slug, reacts || []);
    } else {
      state.reactionsByChannel.set(slug, []);
    }

    if (slug === state.activeSlug) {
      renderHeaderAndBanners();
      renderMessages({ forceBottom });
      renderComposer();
    }
  }

  async function loadOlderMessages(slug) {
    const current = state.messagesByChannel.get(slug) || [];
    const oldest = current[0];
    if (!oldest) return;

    const { data: older, error } = await supabase
      .from("community_messages")
      .select("id, channel_slug, user_id, author_name, author_role, avatar_color, body, reply_to_id, reply_preview, pinned, created_at")
      .eq("channel_slug", slug)
      .lt("created_at", oldest.created_at)
      .order("created_at", { ascending: false })
      .limit(CHANNEL_PAGE_SIZE);

    if (error || !older) return;
    const added = older.slice().reverse();
    const seen = new Set(current.map((m) => m.id));
    const merged = [...added.filter((m) => !seen.has(m.id)), ...current];
    state.messagesByChannel.set(slug, merged);
    state.hasMoreByChannel.set(slug, older.length >= CHANNEL_PAGE_SIZE);

    if (added.length > 0) {
      const { data: reacts } = await supabase
        .from("community_reactions")
        .select("message_id, user_id, emoji")
        .in("message_id", added.map((m) => m.id));
      if (reacts && reacts.length) {
        const curReacts = state.reactionsByChannel.get(slug) || [];
        state.reactionsByChannel.set(slug, [...curReacts, ...reacts]);
      }
    }
    if (slug === state.activeSlug) renderMessages({ keepScroll: true });
  }

  async function selectChannel(slug) {
    if (!slug || slug === state.activeSlug) return;
    state.activeSlug = slug;
    state.pinsOpen = false;
    state.replyTo = null;
    state.unreadChannels.delete(slug);
    safeStorageSet(sessionStorage, CHANNEL_KEY, slug);
    renderChannels();
    renderHeaderAndBanners();
    renderComposer();

    if (!state.messagesByChannel.has(slug)) {
      dom.messagesEl.replaceChildren(el("p", "ch-empty", "Loading messages..."));
      await loadChannelMessages(slug, { forceBottom: true });
    } else {
      renderMessages({ forceBottom: true });
    }
  }

  function findChannelByMessageId(msgId) {
    for (const [slug, msgs] of state.messagesByChannel.entries()) {
      if (msgs.some((m) => Number(m.id) === Number(msgId))) return slug;
    }
    return "";
  }

  function setupRealtime() {
    if (state.realtimeChannel) return;
    const ch = supabase.channel("horma-community-live", {
      config: { presence: { key: state.presenceKey } },
    });

    ch.on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "community_messages" },
      (payload) => {
        const msg = payload.new;
        if (!msg || msg.deleted_at) return;
        const slug = msg.channel_slug;
        const existing = state.messagesByChannel.get(slug);
        if (existing) {
          if (!existing.some((m) => Number(m.id) === Number(msg.id))) {
            existing.push(msg);
          }
          if (slug === state.activeSlug && state.open) {
            renderMessages({ forceBottom: false });
          } else {
            state.unreadChannels.add(slug);
            renderChannels();
          }
        } else if (slug !== state.activeSlug) {
          state.unreadChannels.add(slug);
          renderChannels();
        }
        if (!state.open && slug === "announcements") {
          fabBadge.hidden = false;
        }
      },
    );

    ch.on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "community_messages" },
      (payload) => {
        const msg = payload.new;
        if (!msg) return;
        const list = state.messagesByChannel.get(msg.channel_slug);
        if (!list) return;
        const idx = list.findIndex((m) => Number(m.id) === Number(msg.id));
        if (msg.deleted_at) {
          if (idx >= 0) list.splice(idx, 1);
        } else if (idx >= 0) {
          list[idx] = msg;
        }
        if (msg.channel_slug === state.activeSlug) {
          renderHeaderAndBanners();
          renderMessages({ keepScroll: true });
        }
      },
    );

    ch.on("broadcast", { event: "deleted" }, (payload) => {
      const id = Number(payload?.payload?.id);
      if (!id) return;
      const slug = findChannelByMessageId(id);
      if (!slug) return;
      const list = state.messagesByChannel.get(slug);
      state.messagesByChannel.set(
        slug,
        list.filter((m) => Number(m.id) !== id),
      );
      if (slug === state.activeSlug) {
        renderHeaderAndBanners();
        renderMessages({ keepScroll: true });
      }
    });

    ch.on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "community_reactions" },
      (payload) => {
        const row = payload.new;
        if (!row) return;
        const slug = findChannelByMessageId(row.message_id);
        if (!slug) return;
        const list = state.reactionsByChannel.get(slug) || [];
        const dup = list.some(
          (r) =>
            Number(r.message_id) === Number(row.message_id) &&
            r.user_id === row.user_id &&
            r.emoji === row.emoji,
        );
        if (!dup) {
          list.push(row);
          state.reactionsByChannel.set(slug, list);
          if (slug === state.activeSlug) renderMessages({ keepScroll: true });
        }
      },
    );

    ch.on(
      "postgres_changes",
      { event: "DELETE", schema: "public", table: "community_reactions" },
      (payload) => {
        const oldRow = payload.old;
        if (!oldRow) return;
        const slug = findChannelByMessageId(oldRow.message_id);
        if (!slug) return;
        const list = state.reactionsByChannel.get(slug) || [];
        state.reactionsByChannel.set(
          slug,
          list.filter(
            (r) =>
              !(
                Number(r.message_id) === Number(oldRow.message_id) &&
                r.user_id === oldRow.user_id &&
                r.emoji === oldRow.emoji
              ),
          ),
        );
        if (slug === state.activeSlug) renderMessages({ keepScroll: true });
      },
    );

    ch.on("presence", { event: "sync" }, () => {
      const pres = ch.presenceState();
      state.onlineCount = Math.max(1, Object.keys(pres || {}).length);
      if (dom) dom.onlineText.textContent = `${state.onlineCount} online`;
    });

    ch.subscribe(async (status) => {
      if (status === "SUBSCRIBED" && state.open) {
        await ch.track({ online_at: new Date().toISOString() }).catch(() => {});
      }
    });

    state.realtimeChannel = ch;
  }

  async function initHubData() {
    if (state.loading) return;
    state.loading = true;
    dom.messagesEl.replaceChildren(el("p", "ch-empty", "Connecting to Hormachuelos Hub..."));

    try {
      await refreshIdentity();

      const [{ data: chans }, { data: ann }] = await Promise.all([
        supabase.from("community_channels").select("*").order("sort_order", { ascending: true }),
        supabase
          .from("app_announcements")
          .select("active, badge, message, link_label, link_url")
          .eq("id", "current")
          .maybeSingle(),
      ]);

      state.channels = Array.isArray(chans) ? chans : [];
      state.liveAnnouncement = ann || null;

      const remembered = safeStorageGet(sessionStorage, CHANNEL_KEY);
      const validRemembered = state.channels.some((c) => c.slug === remembered);
      const hasUnreadBanner = !fabBadge.hidden;
      const defaultSlug = hasUnreadBanner && state.channels.some((c) => c.slug === "announcements")
        ? "announcements"
        : state.channels.some((c) => c.slug === "general")
          ? "general"
          : state.channels[0]?.slug || "";

      state.activeSlug = validRemembered ? remembered : defaultSlug;
      state.loaded = true;

      renderUserBar();
      renderChannels();
      renderHeaderAndBanners();
      renderComposer();

      if (state.activeSlug) {
        await loadChannelMessages(state.activeSlug, { forceBottom: true });
      }
      setupRealtime();

      supabase.auth.onAuthStateChange(() => {
        if (state.open) void refreshIdentity();
      });
    } finally {
      state.loading = false;
    }
  }

  // ── 5. Actions (Send, React, Delete, Pin, Mute, Edit Profile) ──

  async function handleSend() {
    const ch = activeChannel();
    if (!ch || state.sending || !dom) return;

    const check = precheckMessage(dom.input.value, { isAdmin: state.me.is_admin });
    if (!check.ok) {
      showNotice(check.detail, 5);
      return;
    }

    const cooldownEnd = state.cooldownUntil.get(ch.slug) || 0;
    if (!state.me.is_admin && cooldownEnd > Date.now()) {
      const wait = Math.ceil((cooldownEnd - Date.now()) / 1000);
      showNotice(`Slowmode active — wait ${formatCountdown(wait)} before posting here again.`, 4);
      return;
    }

    state.sending = true;
    renderComposer();

    try {
      const { data, error } = await supabase.rpc("community_send_message", {
        p_channel: ch.slug,
        p_body: check.clean,
        p_reply_to: state.replyTo ? state.replyTo.id : null,
      });

      if (error) {
        showNotice("Could not send message right now. Please try again.", 5);
        return;
      }

      if (!data || !data.ok) {
        if (data?.code === "muted") {
          state.mutedUntilMs = data.muted_until
            ? Date.parse(data.muted_until) || Date.now() + (Number(data.retry_after_sec) || 60) * 1000
            : Date.now() + (Number(data.retry_after_sec) || 60) * 1000;
          state.muteReason = data.detail || "Automatic anti-spam timeout";
        } else if ((data?.code === "slowmode" || data?.code === "burst") && Number(data.retry_after_sec) > 0) {
          state.cooldownUntil.set(ch.slug, Date.now() + Number(data.retry_after_sec) * 1000);
        }
        showNotice(data?.detail || "Message could not be sent.", 6);
        return;
      }

      dom.input.value = "";
      autoGrowInput();
      state.replyTo = null;
      state.noticeText = "";
      state.noticeUntilMs = 0;

      if (!state.me.is_admin && Number(data.slowmode_seconds) > 0) {
        state.cooldownUntil.set(ch.slug, Date.now() + Number(data.slowmode_seconds) * 1000);
      }

      if (data.message) {
        const list = state.messagesByChannel.get(ch.slug) || [];
        if (!list.some((m) => Number(m.id) === Number(data.message.id))) {
          list.push(data.message);
          state.messagesByChannel.set(ch.slug, list);
        }
        renderMessages({ forceBottom: true });
      }
    } finally {
      state.sending = false;
      renderComposer();
    }
  }

  async function toggleReaction(messageId, emoji) {
    if (!state.me.signed_in) {
      showNotice("Please log in to react to messages.", 4);
      return;
    }
    const ch = activeChannel();
    const { data, error } = await supabase.rpc("community_toggle_reaction", {
      p_message_id: messageId,
      p_emoji: emoji,
    });
    if (error || !data?.ok) {
      if (data?.detail) showNotice(data.detail, 4);
      return;
    }
    if (!ch) return;
    const list = state.reactionsByChannel.get(ch.slug) || [];
    if (data.added) {
      const exists = list.some(
        (r) => Number(r.message_id) === Number(messageId) && r.user_id === state.me.user_id && r.emoji === emoji,
      );
      if (!exists) list.push({ message_id: messageId, user_id: state.me.user_id, emoji });
      state.reactionsByChannel.set(ch.slug, list);
    } else {
      state.reactionsByChannel.set(
        ch.slug,
        list.filter(
          (r) =>
            !(
              Number(r.message_id) === Number(messageId) &&
              r.user_id === state.me.user_id &&
              r.emoji === emoji
            ),
        ),
      );
    }
    renderMessages({ keepScroll: true });
  }

  async function deleteMessage(messageId) {
    const ch = activeChannel();
    const { data, error } = await supabase.rpc("community_delete_message", { p_message_id: messageId });
    if (error || !data?.ok) {
      showNotice(data?.detail || "Could not delete message.", 4);
      return;
    }
    if (ch) {
      const list = state.messagesByChannel.get(ch.slug) || [];
      state.messagesByChannel.set(
        ch.slug,
        list.filter((m) => Number(m.id) !== Number(messageId)),
      );
      renderHeaderAndBanners();
      renderMessages({ keepScroll: true });
    }
    if (state.realtimeChannel) {
      void state.realtimeChannel.send({
        type: "broadcast",
        event: "deleted",
        payload: { id: messageId },
      });
    }
  }

  async function pinMessage(messageId, pinned) {
    const ch = activeChannel();
    const { data, error } = await supabase.rpc("community_pin_message", {
      p_message_id: messageId,
      p_pinned: pinned,
    });
    if (error || !data?.ok) {
      showNotice(data?.detail || "Could not update pin.", 4);
      return;
    }
    if (ch) {
      const list = state.messagesByChannel.get(ch.slug) || [];
      const target = list.find((m) => Number(m.id) === Number(messageId));
      if (target) target.pinned = pinned;
      renderHeaderAndBanners();
      renderMessages({ keepScroll: true });
    }
  }

  async function muteUser(userId, minutes, authorName) {
    const { data, error } = await supabase.rpc("community_mute_user", {
      p_user_id: userId,
      p_minutes: minutes,
      p_reason: `Timed out for ${minutes}m by moderator`,
    });
    if (error || !data?.ok) {
      showNotice(data?.detail || "Could not mute user.", 4);
      return;
    }
    showNotice(`Timed out ${authorName} for ${minutes >= 60 ? minutes / 60 + "h" : minutes + "m"}.`, 5);
  }

  // ── 6. Edit Display Name & Avatar Modal ──

  function openProfileModal() {
    if (!dom || !state.me.signed_in) return;
    state.profileModalOpen = true;
    state.selectedColor = state.me.avatar_color || AVATAR_PALETTE[0];
    dom.nameInput.value = state.me.display_name || "";
    dom.modalErr.hidden = true;
    renderSwatches();
    dom.profileBackdrop.hidden = false;
    dom.nameInput.focus();
  }

  function closeProfileModal() {
    if (!dom) return;
    state.profileModalOpen = false;
    dom.profileBackdrop.hidden = true;
  }

  function renderSwatches() {
    if (!dom) return;
    dom.swatches.replaceChildren();
    for (const color of AVATAR_PALETTE) {
      const b = el("button", "ch-swatch" + (color === state.selectedColor ? " is-selected" : ""));
      b.type = "button";
      b.style.background = color;
      b.setAttribute("aria-label", `Select color ${color}`);
      b.addEventListener("click", () => {
        state.selectedColor = color;
        renderSwatches();
      });
      dom.swatches.appendChild(b);
    }
  }

  async function saveProfile() {
    if (!dom) return;
    dom.modalSave.disabled = true;
    dom.modalErr.hidden = true;
    try {
      const { data, error } = await supabase.rpc("community_set_profile", {
        p_display_name: dom.nameInput.value,
        p_avatar_color: state.selectedColor,
      });
      if (error || !data?.ok) {
        dom.modalErr.textContent = data?.detail || "Could not save profile.";
        dom.modalErr.hidden = false;
        return;
      }
      state.me.display_name = data.display_name;
      state.me.avatar_color = data.avatar_color;
      renderUserBar();
      closeProfileModal();
    } finally {
      dom.modalSave.disabled = false;
    }
  }

  // ── 7. Open / Close Launcher Lifecycle ──

  function openPanel() {
    ensurePanel();
    state.open = true;
    fab.classList.add("is-open");
    fab.setAttribute("aria-expanded", "true");
    fabBadge.hidden = true;
    safeStorageSet(localStorage, SEEN_KEY, new Date().toISOString());
    dom.panel.hidden = false;
    if (!state.loaded) {
      void initHubData();
    } else if (state.realtimeChannel) {
      void state.realtimeChannel.track({ online_at: new Date().toISOString() }).catch(() => {});
    }
    if (state.me.signed_in && !dom.composerBox.hidden) {
      setTimeout(() => dom.input.focus(), 40);
    }
  }

  function closePanel() {
    if (!dom) return;
    state.open = false;
    state.pinsOpen = false;
    state.activePopoverMsgId = null;
    state.activePopoverKind = "";
    closeProfileModal();
    toggleSidebar(false);
    dom.panel.hidden = true;
    fab.classList.remove("is-open");
    fab.setAttribute("aria-expanded", "false");
    if (state.realtimeChannel) {
      void state.realtimeChannel.untrack().catch(() => {});
    }
    fab.focus();
  }

  fab.addEventListener("click", () => {
    if (state.open) closePanel();
    else openPanel();
  });

  document.addEventListener("keydown", (ev) => {
    if (!state.open || ev.key !== "Escape") return;
    if (state.profileModalOpen) {
      closeProfileModal();
      return;
    }
    if (state.activePopoverMsgId !== null) {
      state.activePopoverMsgId = null;
      state.activePopoverKind = "";
      renderMessages({ keepScroll: true });
      return;
    }
    if (state.pinsOpen) {
      state.pinsOpen = false;
      renderPinsDrawer();
      return;
    }
    closePanel();
  });

  window.addEventListener("pagehide", () => {
    if (state.realtimeChannel) {
      void supabase.removeChannel(state.realtimeChannel).catch(() => {});
      state.realtimeChannel = null;
    }
  });
})();
