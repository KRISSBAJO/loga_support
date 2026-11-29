/*!
 * LogaSupport help widget.
 *
 * Add it to any page, loaded from your own help center's address:
 *
 *   <script>
 *     window.logaSupportSettings = {
 *       // Optional. Returns an identity token your server signed for the
 *       // signed-in customer, so they open the widget already signed in.
 *       identityToken: () => fetch("/support-token").then((r) => r.text()),
 *       label: "Help",        // optional: text on the button
 *       color: "#0b0d12",     // optional: the button's colour
 *       position: "right",    // optional: "right" or "left"
 *       hideLauncher: false,  // optional: open it yourself with LogaSupport.open()
 *     };
 *   </script>
 *   <script src="https://YOUR-WORKSPACE.help.example.com/widget.js" async></script>
 *
 * Then: LogaSupport.open(), LogaSupport.close(), LogaSupport.toggle().
 */
(function () {
  "use strict";
  if (window.LogaSupport && window.LogaSupport.loaded) return;

  var script = document.currentScript;
  if (!script || !script.src) return;
  // The help center this script was loaded from is the one it opens.
  var origin = new URL(script.src).origin;
  var settings = window.logaSupportSettings || {};
  var side = settings.position === "left" ? "left" : "right";
  var ownColor = typeof settings.color === "string";
  var color = ownColor ? settings.color : "#0b0d12";
  var label = typeof settings.label === "string" ? settings.label : "Help";

  var panel = null;
  var frame = null;
  var button = null;
  var isOpen = false;

  var style = document.createElement("style");
  style.textContent =
    ".lgs-button{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;display:inline-flex;align-items:center;gap:8px;" +
    "height:52px;padding:0 20px 0 16px;border:0;border-radius:999px;color:#fff;cursor:pointer;" +
    "font:600 15px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;" +
    "box-shadow:0 1px 2px rgba(11,13,18,.12),0 12px 28px -8px rgba(11,13,18,.35);transition:transform .15s ease}" +
    ".lgs-button:hover{transform:translateY(-1px)}" +
    ".lgs-button:focus-visible{outline:2px solid #0b0d12;outline-offset:3px}" +
    ".lgs-panel{position:fixed;bottom:84px;" + side + ":20px;z-index:2147483000;width:400px;max-width:calc(100vw - 40px);" +
    "height:680px;max-height:calc(100vh - 104px);border-radius:20px;overflow:hidden;background:#fff;border:1px solid #e8eaee;" +
    "box-shadow:0 1px 2px rgba(11,13,18,.06),0 32px 64px -24px rgba(11,13,18,.35);" +
    "opacity:0;transform:translateY(8px);pointer-events:none;transition:opacity .18s ease,transform .18s ease}" +
    ".lgs-panel[data-open=true]{opacity:1;transform:none;pointer-events:auto}" +
    ".lgs-frame{display:block;width:100%;height:100%;border:0}" +
    "@media (max-width:480px){.lgs-panel{inset:0;width:auto;max-width:none;height:auto;max-height:none;border-radius:0;border:0}}" +
    "@media (prefers-reduced-motion:reduce){.lgs-button,.lgs-panel{transition:none}}";
  document.head.appendChild(style);

  /** Dark or white text, whichever reads better on the button's colour. */
  function textOn(hex) {
    var match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!match) return "#fff";
    var light = [1, 2, 3].map(function (index) {
      var channel = parseInt(match[index], 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    var luminance = 0.2126 * light[0] + 0.7152 * light[1] + 0.0722 * light[2];
    return luminance > 0.4 ? "#0b0d12" : "#fff";
  }

  function paint() {
    if (!button) return;
    button.style.background = color;
    button.style.color = textOn(color);
  }

  // Unless this site chose a colour, use the one the workspace set under Branding.
  if (!ownColor && window.fetch) {
    fetch(origin + "/v1/portal/info")
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (info) {
        var brand = info && info.workspace && info.workspace.brand;
        if (brand && /^#[0-9a-f]{6}$/i.test(brand.color || "")) {
          color = brand.color;
          paint();
        }
      })
      .catch(function () {});
  }

  function token() {
    var source = settings.identityToken;
    if (!source) return Promise.resolve(null);
    try {
      return Promise.resolve(typeof source === "function" ? source() : source).then(
        function (value) {
          return typeof value === "string" && value.trim() ? value.trim() : null;
        },
        function () {
          return null;
        },
      );
    } catch (error) {
      return Promise.resolve(null);
    }
  }

  function build() {
    panel = document.createElement("div");
    panel.className = "lgs-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", label);
    frame = document.createElement("iframe");
    frame.className = "lgs-frame";
    frame.title = label;
    frame.allow = "clipboard-write";
    panel.appendChild(frame);
    document.body.appendChild(panel);
    // The token rides in the fragment, which is never sent to a server or logged.
    token().then(function (value) {
      frame.src = origin + "/" + (value ? "#identity=" + encodeURIComponent(value) : "");
    });
  }

  function open() {
    if (!panel) build();
    isOpen = true;
    panel.setAttribute("data-open", "true");
    if (button) button.setAttribute("aria-expanded", "true");
  }

  function close() {
    isOpen = false;
    if (panel) panel.setAttribute("data-open", "false");
    if (button) {
      button.setAttribute("aria-expanded", "false");
      button.focus();
    }
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  // The help center inside the frame asks to be closed with this message.
  window.addEventListener("message", function (event) {
    if (event.origin === origin && event.data && event.data.type === "logasupport:close") close();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && isOpen) close();
  });

  function mount() {
    if (settings.hideLauncher) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = "lgs-button";
    paint();
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML =
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>';
    button.appendChild(document.createTextNode(label));
    button.addEventListener("click", toggle);
    document.body.appendChild(button);
  }

  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount);

  window.LogaSupport = { loaded: true, open: open, close: close, toggle: toggle };
})();
