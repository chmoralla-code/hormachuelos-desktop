// When the Windows installer is downloaded, a quiet popup plays the install
// recording and says what to do about the blue SmartScreen notice. The
// download itself is never held up: the link works as usual underneath.
(() => {
  const VIDEO = "media/install-walkthrough.mp4";
  const POSTER = "media/install-walkthrough.jpg";
  const CSS = `
.wi-pop { position: fixed; inset: 0; z-index: 1100; display: grid; place-items: center; padding: 16px;
  background: rgba(20, 15, 10, .62); opacity: 0; transition: opacity .2s ease; }
.wi-pop.is-in { opacity: 1; }
.wi-card { position: relative; width: min(720px, 100%); background: #fbf7f0; border-radius: 18px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, .45); overflow: hidden; transform: translateY(10px); transition: transform .25s ease; }
.wi-pop.is-in .wi-card { transform: none; }
.wi-card video { display: block; width: 100%; aspect-ratio: 1918 / 1010; background: #1d1712; }
.wi-body { padding: 16px 20px 18px; font-family: "Lora", Georgia, serif; color: #2a2016; }
.wi-title { margin: 0 0 6px; font: 700 18px/1.25 "Sora", "Segoe UI", sans-serif; }
.wi-text { margin: 0; font-size: 15px; line-height: 1.5; color: #5a4630; }
.wi-text b { color: #2a2016; }
.wi-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; margin-top: 14px; }
.wi-sound { background: none; border: 0; padding: 0; cursor: pointer; font: 600 13px/1 "Sora", "Segoe UI", sans-serif; color: #5a4630; text-decoration: underline; }
.wi-ok { cursor: pointer; padding: 10px 20px; border: 0; border-radius: 999px; background: #2a2016; color: #fbf7f0;
  font: 700 14px/1 "Sora", "Segoe UI", sans-serif; }
.wi-ok:hover { background: #8e3a1c; }
.wi-x { position: absolute; top: 10px; right: 10px; width: 34px; height: 34px; border: 0; border-radius: 50%; cursor: pointer;
  background: rgba(20, 15, 10, .55); color: #fff; font-size: 16px; line-height: 1; }
html.wi-open { overflow: hidden; }
@media (max-width: 520px) { .wi-title { font-size: 16px; } .wi-text { font-size: 14px; } }
@media (prefers-reduced-motion: reduce) { .wi-pop, .wi-card { transition: none; } }`;

  let pop = null;

  function close() {
    if (!pop) return;
    const video = pop.querySelector("video");
    if (video) video.pause();
    pop.classList.remove("is-in");
    document.documentElement.classList.remove("wi-open");
    const gone = pop;
    pop = null;
    setTimeout(() => gone.remove(), 220);
  }

  function open() {
    if (pop) return;
    if (!document.getElementById("wi-style")) {
      const style = document.createElement("style");
      style.id = "wi-style";
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    pop = document.createElement("div");
    pop.className = "wi-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", "How to install on Windows");
    pop.innerHTML = `
      <div class="wi-card">
        <button type="button" class="wi-x" aria-label="Close">✕</button>
        <video src="${VIDEO}" poster="${POSTER}" playsinline preload="auto"></video>
        <div class="wi-body">
          <p class="wi-title">Your download has started</p>
          <p class="wi-text">If Windows shows a blue <b>"Windows protected your PC"</b> notice, click <b>More info</b>, then <b>Run anyway</b>. It's a normal check for new apps, not a virus warning.</p>
          <div class="wi-row">
            <button type="button" class="wi-sound">Sound off</button>
            <button type="button" class="wi-ok">Got it</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(pop);
    document.documentElement.classList.add("wi-open");
    requestAnimationFrame(() => pop && pop.classList.add("is-in"));

    const video = pop.querySelector("video");
    const sound = pop.querySelector(".wi-sound");
    const label = () => { sound.textContent = video.muted ? "Sound on" : "Sound off"; };
    // The click that started the download counts as a gesture, so the
    // voice-over may play; a browser that still refuses gets it muted.
    video.muted = false;
    video.play().catch(() => { video.muted = true; video.play().catch(() => {}); }).finally(label);
    video.addEventListener("click", () => (video.paused ? video.play() : video.pause()));
    sound.addEventListener("click", () => { video.muted = !video.muted; label(); });
    pop.querySelector(".wi-ok").addEventListener("click", close);
    pop.querySelector(".wi-x").addEventListener("click", close);
    pop.addEventListener("click", (event) => { if (event.target === pop) close(); });
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest('a[href$="HORMACHUELOS-Setup.exe"]');
    if (!link) return;
    // Let the download go ahead, then show the walkthrough.
    setTimeout(open, 150);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
})();
