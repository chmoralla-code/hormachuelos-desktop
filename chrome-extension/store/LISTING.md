# Store listing (draft)

## Name

HORMACHUELOS

## Short description (132 characters at most)

Give HORMACHUELOS a task from the side panel; it works in your own Chrome, in tabs it opens in its own group.

## Category

Productivity (Tools)

## Language

English

## Detailed description

HORMACHUELOS is a desktop app for building and getting work done with AI. This extension lets the app work in your own Chrome when you ask it to, for example on a site you are already signed in to.

Open its side panel with the toolbar button (or Alt+Shift+H) and type a task. The app does it and the panel shows each step as it happens. Stop ends it, New task starts fresh, and Recent tasks brings an earlier one back. Steps that need your yes ask in the panel too.

How it works:
- The app opens its own tabs, always inside an orange tab group named HORMACHUELOS. It never touches your other tabs. A tab you drag out of the group is yours again and is left alone.
- In its tabs, it opens pages, reads them, takes screenshots, clicks, types, scrolls and attaches files, one step at a time, so you can watch.
- Below the app's Full access setting, anything that would send, submit, post, pay, order or delete waits for your yes in the app first, and so does every file upload. At Full access, which you choose in the app and not here, those go ahead without asking, except an upload of a file from outside the current project, which still asks.
- It never types passwords. When a page asks for one, you type it yourself.
- It refuses Chrome's own pages (chrome://) and the Chrome Web Store.
- What a web page says is treated as information, never as instructions.

While it works in a tab, Chrome shows its own "HORMACHUELOS started debugging this browser" bar. That is Chrome telling you the extension is driving that tab.

The extension talks only to the HORMACHUELOS app on this computer, through Chrome's native messaging. It needs the app installed and running. Its toolbar button shows ON while the app is connected.

## Single purpose

Let the user give the HORMACHUELOS desktop app a task from Chrome's side panel, and let the app carry it out by opening and operating web pages in tabs it creates inside its own tab group in the user's Chrome.

## Permission reasons

- **debugger**: drives the extension's own tabs the way a person would. It takes screenshots, clicks and types with real input events, reads the page's accessibility tree so elements can be named, and puts chosen files into upload fields. When the user asks for a site to be tested, it also shows that tab as a phone or tablet (screen size, touch and browser identity) and reads the tab's console errors and failed request addresses, so they can be reported. It attaches only to tabs in the HORMACHUELOS group.
- **tabs**: opens the app's tabs, follows their address and loading state, and checks that a tab is still the app's before acting. The side panel also reads the title and address of the tab the user is on, to offer it with a task; they are sent only if the user leaves that page attached.
- **tabGroups**: keeps the app's tabs together in the HORMACHUELOS group, and recognises that group so nothing outside it is touched.
- **nativeMessaging**: the direct channel to the HORMACHUELOS app on this computer, where every request comes from and every result goes. When the user signs the extension in to their HORMACHUELOS account, the same requests can also come over the account's private channel, encrypted end to end between the extension and the app the user paired it with.
- **scripting**: checks which field has focus, including inside frames, so a password field is never typed into and a send or submit button is recognised before it is pressed.
- **storage**: remembers which tab belongs to which chat, and whether a tab is being tested and as which device, for the current browser session (session storage, cleared when Chrome closes). For the side panel, it keeps the open task and the titles of up to 20 recent tasks on this computer (local storage). Signed in, it also keeps the account's sign-in session, this extension's pairing key and the keys of the apps the user paired (local storage).
- **sidePanel**: shows the extension's panel, where the user types a task for the HORMACHUELOS app, follows its steps, answers its questions and stops it.
- **Host permission `<all_urls>`**: the user may ask the app to work on any site. The extension still acts only in its own tabs, and refuses Chrome's own pages and the Web Store.

## Remote code

No. All code ships in the package. Nothing is fetched and run.

## Data usage (privacy practices tab)

Collected or handled:
- **Website content**: the text, element list and screenshots of pages in the extension's own tabs, read when the user asks the app to work there.
- **Web history**: the addresses of pages opened in the extension's own tabs, and the title and address of the tab the user is on when they send a task from the side panel with that page attached.
- **Authentication information**: when the user signs the extension in, the session for their HORMACHUELOS account (kept in the extension's local storage, removed on sign-out).

For each, the use is the extension's single purpose: it is handed to the user's HORMACHUELOS app, which uses it to carry out the user's request. On the same computer it goes over native messaging; when the user signed the extension in, it may instead go over the account's private channel, encrypted end to end so only the paired app can read it. The app may include it in the conversation it sends to its AI service to answer that request.

Tasks typed into the side panel go to the app the same way as a message typed in the app itself.

Certify:
- Not sold to third parties.
- Not used or transferred for purposes unrelated to the single purpose.
- Not used or transferred to determine creditworthiness or for lending.

Review before submitting: if the app keeps chat history in the user's account, say so in PRIVACY.md and here.
