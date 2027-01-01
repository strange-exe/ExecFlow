// ExecFlow's releases (named CodeEditor until 0.16.0, as the older entries say), newest first: the one source for CHANGELOG.md (scripts/write-changelog.mjs
// writes it; a unit test keeps the two equal) and for the About page's "What's new". Every push to
// main deployed the site; pushes that shipped no change to the app (tests, CI) are not versions.
// Up to 0.8.0, later pushes on a release's day were listed under that release. From 0.8.1 on, every
// push that changes what students get (src, public, functions, the HTML pages) is a new version, so
// What's new can announce it. Features bump the minor number, fixes the patch number; the Privacy
// and Terms pages count as fixes, not features.
// Dates are the day the release went live (India time). No DOM code here: the About page renders it.

export const KINDS = ["added", "changed", "fixed"] as const;
export type Kind = (typeof KINDS)[number];

export interface Release {
  version: string;
  /** YYYY-MM-DD, the day it went live. */
  date: string;
  title: string;
  items: { kind: Kind; text: string }[];
}

export const CHANGELOG: readonly Release[] = [
  {
    version: "0.39.0",
    date: "2027-01-01",
    title: "The Lightbox editor, a new About page, and runs shown as their stages",
    items: [
      { kind: "added", text: "The flowchart's key names the dashed ring round the box at your cursor." },
      { kind: "changed", text: "The editor's new look, the Lightbox: the top bar, files, code, output and chart sit as panes of the theme's own colour over two soft lights. No theme loses contrast for it: a theme that would, and Reduce transparency, get solid panes." },
      { kind: "changed", text: "The run header shows a run as its stages, such as Compiled 480 ms > Ran 4 ms > Exit 0, with peak memory beside the file name. A failed build names its stage and its number of errors." },
      { kind: "changed", text: "A new About page: the headline beside a live editor, soft light behind layered panels, and a line that follows the page down to an End. Its video shows the new editor." },
      { kind: "changed", text: "Run and Stop are one width, so the buttons after Run no longer move when a run starts." },
      { kind: "fixed", text: "Stop, Ctrl+C and the time limits no longer get lost now and then in a Python run, or in the Python console, which then lost its names." },
      { kind: "fixed", text: "A variable name over 300 characters no longer turns off the values for a whole C or C++ file." },
      { kind: "fixed", text: "A C or C++ run with steps whose program had to start again never mixes the first try's steps into its trace." },
      { kind: "fixed", text: "An open menu stays open when a slow file open finishes." },
      { kind: "fixed", text: "Compare with synced checks a file's size before downloading it, and refuses one over 1 MB." },
      { kind: "fixed", text: "Screen readers hear each control's visible words in its name: the Problems and Output counts, the command palette and the file badges." },
      { kind: "fixed", text: "On phones, the floating Run no longer covers the last links of an empty editor." },
    ],
  },
  {
    version: "0.38.0",
    date: "2026-12-23",
    title: "Learner and Developer profiles, steps and values for C and C++, practice checks, and memory after a run",
    items: [
      { kind: "added", text: "A Learner or Developer profile at the top of Settings. Developer adds Vim keys, a Python console, a split editor and the History dialog; Learner keeps the screen as it was." },
      { kind: "added", text: "Run with steps for C and C++: the same steps, counts and keys as Python. A normal Run is never changed, and With values beside it also shows scalar variables' values." },
      { kind: "added", text: "The Checks tab: save practice cases for a file, run them all at once, and see each output's difference from the expected one." },
      { kind: "added", text: "After a run, the header shows memory beside the run time: a C or C++ program's peak of its 256 MB, or what Python has used of its 512 MB." },
      { kind: "added", text: "History (Developer profile): a synced file's commits on GitHub, a comparison of any two versions, and Restore this version as an ordinary edit." },
      { kind: "added", text: "Save as PDF can add each file's flowcharts and the output of its last run after its code." },
      { kind: "added", text: "Six more theme families in Settings, from their published palettes: SynthWave '84, Cobalt2, Winter is Coming (Dark Blue, Dark Black and Light), Aura (Dark and Soft Dark), Andromeda, and Sonokai (Default, Atlantis, Andromeda, Shusia, Maia and Espresso)." },
      { kind: "added", text: "A chosen theme spreads from the control that chose it as a circle. With reduced motion on, it changes at once." },
      { kind: "added", text: "Report a problem... in Search shows details to copy and a link to GitHub issues." },
      { kind: "changed", text: "Signed-in work syncs at once when the tab is hidden or closed, and the browser warns before you leave work that a sync couldn't finish." },
    ],
  },
  {
    version: "0.37.1",
    date: "2026-12-19",
    title: "A Python program can no longer send messages to its own runner",
    items: [
      { kind: "fixed", text: "A Python program could send a message to the part of ExecFlow that runs it, as if the page had sent it. It could make input() fail this way. Those messages are now ignored, so only the page can tell Python what to run." },
    ],
  },
  {
    version: "0.37.0",
    date: "2026-12-01",
    title: "Newer C++ words, numpy and pandas in suggestions, and no sync after a failed save",
    items: [
      { kind: "added", text: "With C++20 or C++23 chosen in Settings, suggestions offer the newer C++ words: concept, requires, consteval, constinit, co_await, co_return, co_yield and char8_t." },
      { kind: "added", text: "After import and from, suggestions offer numpy and pandas as well as the standard library." },
      { kind: "fixed", text: "When a file couldn't be saved, a sync, a share link or GitHub sign-in no longer goes ahead with the older text: it stops and says why." },
      { kind: "fixed", text: "C and C++ messages whose code snippet spans several lines are read whole, instead of leaving part of them as an unexplained message." },
      { kind: "fixed", text: "Python's quick start keeps a check of the copy it starts from, and starts the full way when that copy is damaged. The first Python start after this update is the slower one, once." },
    ],
  },
  {
    version: "0.36.1",
    date: "2026-11-19",
    title: "Joined symbols work again",
    items: [
      { kind: "fixed", text: "\"Joined symbols in code\" in Settings works again: with it on, != == -> <= >= and similar pairs are drawn as single shapes. Since 0.36.0 the switch changed nothing, because the copy of Geist Mono we shipped had no joined shapes; ExecFlow now uses Geist Mono's own release, which has them." },
    ],
  },
  {
    version: "0.36.0",
    date: "2026-11-19",
    title: "A new workbench, and step through a Python run",
    items: [
      { kind: "added", text: "After a Python run, step through it one line at a time: Previous and Next (or the Left and Right arrow keys) move a step, the code shows how many times each line has run so far, the flowchart outlines the current box and draws only the arrows taken, and a Variables row shows each variable's value at that step, marking the ones that just changed. C and C++ say step-through is Python only for now." },
      { kind: "changed", text: "The editor has a new layout: an icon rail beside the files, a top bar with the search field and GitHub status, the flowchart on a board of its own with its tools in one bar, and a status bar along the foot." },
      { kind: "changed", text: "The new default theme is Electric Blue, in light and dark, with TASA Orbiter for the interface and Geist Mono for code. If you used the old default (Signal), you're moved to Electric Blue once; Signal is still in Settings." },
      { kind: "changed", text: "On a phone, Code, Flowchart and Output are tabs along the bottom, the stepper has its own row, and Run floats above it. The flowchart's legend folds behind a Key button, so the whole chart fits on screen." },
      { kind: "fixed", text: "After you run a Python program in one folder, the mistake checks on a file in another folder now start a fresh Python, so nothing the program left behind can see that file." },
    ],
  },
  {
    version: "0.35.1",
    date: "2026-11-18",
    title: "One broken file no longer stops another from running",
    items: [
      { kind: "fixed", text: "In C and C++, an error in a file your program doesn't include no longer stops it from running: that file is left out, Output says which one and why, and Problems still lists its errors. A file your program does include still has to build." },
    ],
  },
  {
    version: "0.35.0",
    date: "2026-11-17",
    title: "A new About page: your code becomes a graph, then it runs",
    items: [
      { kind: "added", text: "The About page shows a program folding into its flowchart and running: the path it took lights up, each box counts how many times it ran, and you can step through the run with the arrow keys, in Python, C or C++." },
      { kind: "changed", text: "The About page has a new look, with its own light and dark switch, and its fonts load from ExecFlow itself." },
      { kind: "fixed", text: "After one visit, the About page's screenshot of the editor also opens offline." },
    ],
  },
  {
    version: "0.34.1",
    date: "2026-11-17",
    title: "Phones keep their size, and screen readers hear more",
    items: [
      { kind: "fixed", text: "On an iPhone or iPad, tapping into a text field no longer zooms the whole page in: fields on touch screens use 16 px text." },
      { kind: "fixed", text: "Screen readers now hear a rename that can't be used (a name already taken) and a problem with the Arguments when you leave the field. The search result counts are read once you stop typing, not on every key." },
      { kind: "fixed", text: "Program input, file names and searches are never autocorrected on phones. The GitHub connect form tells screen readers which fields are required, and the key hint under the program's input is read with it." },
    ],
  },
  {
    version: "0.34.0",
    date: "2026-11-17",
    title: "C and C++ get ready on their own, and sharing from any tab",
    items: [
      { kind: "changed", text: "Opening a C or C++ file starts its one-time download by itself, as Python does, so Run is ready sooner. If the download fails, Try again waits for you." },
      { kind: "added", text: "A tab open beside the one you edit in can now make code links and short links. Repository links and gists are still made in the tab you edit in." },
      { kind: "changed", text: "Opening the same shared folder twice opens the copy you already have, rather than adding it again as lab1-2." },
    ],
  },
  {
    version: "0.33.2",
    date: "2026-11-16",
    title: "Renaming with Chinese, Japanese or Korean input",
    items: [
      { kind: "fixed", text: "Renaming a file or folder with a Chinese, Japanese or Korean keyboard: the Enter that picks a word no longer saves the name half typed, and Escape no longer cancels the rename." },
    ],
  },
  {
    version: "0.33.1",
    date: "2026-11-15",
    title: "A tidier shared-code preview",
    items: [
      { kind: "fixed", text: "On a phone, long lines in a shared link's preview wrap as they do in the editor, instead of running off the side." },
      { kind: "fixed", text: "The output box in a shared link's preview appears when a program runs, not empty beside the C/C++ download offer." },
    ],
  },
  {
    version: "0.33.0",
    date: "2026-11-15",
    title: "Try shared code before you keep it",
    items: [
      { kind: "added", text: "A shared link opens in a read-only editor with line numbers, highlighting and its flowchart, and a Run of its own: the program runs and takes typed input, and nothing it writes reaches your files." },
      { kind: "changed", text: "When the same file is already in your files, the link opens that one instead of adding a copy." },
      { kind: "changed", text: "Closing a shared link without adding it leaves Open again in the notice, so the link isn't lost." },
    ],
  },
  {
    version: "0.32.0",
    date: "2026-11-08",
    title: "Horizon and Material themes",
    items: [
      { kind: "added", text: "Two more theme families in Settings: Horizon (Dark and Bright) and Material (Default, Palenight, Ocean, Darker and Lighter), from their published palettes." },
    ],
  },
  {
    version: "0.31.0",
    date: "2026-11-08",
    title: "Choose your layout",
    items: [
      { kind: "added", text: "On wider screens, a Layout button in the top bar puts the output below or beside your code, with or without the flowchart, or shows the code alone. Your choice is remembered." },
      { kind: "changed", text: "With the output beside your code, it is open there as soon as the page loads, not only after your first run." },
    ],
  },
  {
    version: "0.30.0",
    date: "2026-11-05",
    title: "A new About page, with themes you can try",
    items: [
      { kind: "added", text: "A Licences page beside Privacy and Terms lists every open-source part ExecFlow uses, each with its licence in full and a box to find one. The single text file is still there." },
      { kind: "changed", text: "The About page opens on the editor itself: a C program beside its flowchart, with the line you're on marked in both. It replaces the 3D scene, so the page loads less and shows what ExecFlow does." },
      { kind: "added", text: "On the About page, Your colours lets you pick any of the built-in themes and see the editor drawn in it, before you change anything in Settings." },
      { kind: "changed", text: "The launch video is new: 23 seconds of ExecFlow as it is today, from typing a program to its flowchart on a phone." },
      { kind: "added", text: "The launch video has a light and a dark version, and the page plays the one that matches its theme." },
      { kind: "changed", text: "In What's new, the current release has a crisp ring and a slower, thinner beacon, and the timeline leads down from it in the accent colour." },
      { kind: "fixed", text: "The launch video's Pause button no longer turns see-through when the pointer is on it." },
    ],
  },
  {
    version: "0.29.0",
    date: "2026-11-03",
    title: "A phone layout built for thumbs, and clearer menus",
    items: [
      { kind: "added", text: "On phones, a Code and Flowchart switch at the top shows one or the other, full size." },
      { kind: "added", text: "On phones, Run sits in a dock at the bottom, in reach of your thumb, with the run's status and its last three lines of output. All output opens the whole console, and your code stays on screen after a run." },
      { kind: "added", text: "On phones, a bar above the on-screen keyboard keeps Run and Hide keyboard in reach while you type." },
      { kind: "changed", text: "On phones, long lines wrap, and a wrapped line keeps its indent, so the shape of your code stays clear." },
      { kind: "changed", text: "On wider screens, the code menu and File actions put their items in named groups, and the item you're on is marked with a bar. Shortcuts are shown quietly beside each item." },
      { kind: "changed", text: "An item you can't use right now stays in the menu and says why when you choose it." },
      { kind: "changed", text: "Capture has a camera icon, and from 1280 px wide the toolbar buttons show their names." },
      { kind: "changed", text: "Each file in the list and in the tabs has a new badge: a short word for its language in that language's colour, with a bar beside it." },
      { kind: "changed", text: "Tabs show whole file names where they fit. When there are more tabs than room, the row scrolls and says how many more there are." },
      { kind: "fixed", text: "In Safari, Import files and Import a folder could do nothing when the workspace was slow to answer. The file picker now opens straight away." },
    ],
  },
  {
    version: "0.28.3",
    date: "2026-11-03",
    title: "Pause means pause",
    items: [
      { kind: "fixed", text: "On the About page, the launch video's button now does what its label says. A press on Pause video could start the video again if the player was catching up at that moment." },
    ],
  },
  {
    version: "0.28.2",
    date: "2026-11-03",
    title: "The video's Pause button always answers",
    items: [
      { kind: "fixed", text: "On the About page, a press of the launch video's Pause button could do nothing while the video caught up after a stall. Every press now lands." },
    ],
  },
  {
    version: "0.28.1",
    date: "2026-11-03",
    title: "No repeat downloads after a damaged one",
    items: [
      { kind: "fixed", text: "When Python's one-time download arrived damaged, ExecFlow downloaded it twice more by itself, each time the whole file. It now stops at once and waits for you to press Run, as its message says." },
    ],
  },
  {
    version: "0.28.0",
    date: "2026-11-03",
    title: "Notices that know when to go",
    items: [
      { kind: "changed", text: "A notice that only confirms what you just did, such as Line wrapping is on or a saved download, goes by itself after 6 seconds. It waits while you point at it or a button in it has the focus." },
      { kind: "changed", text: "Errors, warnings and notices with a button stay until you deal with them, as before." },
      { kind: "changed", text: "On wider screens a new notice rises into place, so a message that comes again is easy to spot. With reduced motion on, it just appears." },
    ],
  },
  {
    version: "0.27.0",
    date: "2026-11-03",
    title: "Your Python program's path in the flowchart, and a layout you can arrange",
    items: [
      { kind: "added", text: "After a Python run, the flowchart shows the way the program went: each Yes and No, and each loop, is drawn thicker the more often it ran, with a count such as 5x beside it." },
      { kind: "added", text: "The chart says what the last run did in words too (for screen readers), and Steps as text lists the same counts." },
      { kind: "added", text: "An exported SVG or PNG of the chart keeps the path of the last run." },
      { kind: "changed", text: "Editing the code clears the path, since it no longer matches the program. C and C++ programs show no path yet." },
      { kind: "added", text: "On wide screens, drag the bar between your code and the flowchart (or use the arrow keys) to give either one more room. ExecFlow remembers the size." },
      { kind: "added", text: "Hide the flowchart with the button at the end of its bar, and bring it back with Flowchart above your code." },
      { kind: "added", text: "Put the output beside your code instead of under it with the new button in the output's header, and size it with its own bar." },
      { kind: "added", text: "Focus code (Shift+Alt+Enter) gives your code the whole window, and Esc puts everything back as it was. Full screen is in the command search." },
      { kind: "changed", text: "On wide screens the problems count under your code is the one place to open the problems list, and Output takes you back." },
      { kind: "changed", text: "On wide screens the output stays folded away until your first run, even when ExecFlow spots a problem as you type." },
      { kind: "fixed", text: "Scrollbars are thinner and match the theme, so two scrollbars no longer meet between the code and the flowchart." },
    ],
  },
  {
    version: "0.26.0",
    date: "2026-11-02",
    title: "Code and its flowchart side by side",
    items: [
      { kind: "added", text: "On wide screens (1100 px and up) the flowchart has a board of its own beside your code, on a dotted ground, and follows your code as you type." },
      { kind: "changed", text: "Run, the result of the last run and the problems count now sit at the foot of the code, above the output. The count opens the Problems list." },
      { kind: "changed", text: "On wide screens the file list opens from the Files button above the code, and closes when you open a file or press Escape." },
      { kind: "changed", text: "On wide screens the output is light in the light theme, and always sits under the code; its height can still be changed." },
      { kind: "changed", text: "After a run fails, Run keeps a dark outline so it is easy to find, while Go to error leads." },
    ],
  },
  {
    version: "0.25.0",
    date: "2026-11-02",
    title: "Three new flowchart guides",
    items: [
      { kind: "added", text: "Flowchart examples: eight classic exercises, from the largest of three numbers to simple interest, each in C and Python with its flowchart, a real run and a common mistake." },
      { kind: "added", text: "Loop flowcharts: for, while and do-while, nested loops, break and continue, each in C and Python with its chart, and three common loop mistakes: off by one, a loop that never ends, and changing the loop variable." },
      { kind: "added", text: "If-else flowcharts: if, else if, nested if, C's switch and Python's match, with the classic mistakes: = for ==, comparing strings, the dangling else and the missing break." },
      { kind: "changed", text: "Every guide, and the first screen, now links to all seven guides." },
    ],
  },
  {
    version: "0.24.1",
    date: "2026-11-01",
    title: "C and C++ run at once after the download in Safari",
    items: [
      { kind: "fixed", text: "In Safari, a C or C++ program run straight after the one-time C/C++ download could be stopped with \"ran for longer than 15 s\" before it printed anything. It now starts at once." },
    ],
  },
  {
    version: "0.24.0",
    date: "2026-10-31",
    title: "Python's download is checked more closely",
    items: [
      { kind: "changed", text: "Python's download stops as soon as a file is bigger than it should be, and Python runs only from files whose fingerprint matches the one this version of ExecFlow expects, even when your browser couldn't keep them." },
      { kind: "changed", text: "The copy of Python kept on your device is checked again once each time you open ExecFlow; a copy that changed is downloaded again." },
      { kind: "fixed", text: "Offline in a browser that keeps nothing on your device, Python now says it downloads each time it starts, instead of promising a one-time download." },
    ],
  },
  {
    version: "0.23.0",
    date: "2026-10-31",
    title: "A lighter About page, and the new mark in the launch video",
    items: [
      { kind: "changed", text: "The About page's pictures load as AVIF where your browser supports it, about a third smaller than before; other browsers keep the WebP pictures." },
      { kind: "changed", text: "The launch video and its poster show the new blue-to-teal ExecFlow mark, and the video is a little smaller." },
    ],
  },
  {
    version: "0.22.1",
    date: "2026-10-31",
    title: "Huge flowcharts are turned down sooner",
    items: [
      { kind: "fixed", text: "A function with hundreds of break and continue lines is now called too big to draw in about a second instead of two or three, without the page pausing while it is worked out." },
    ],
  },
  {
    version: "0.22.0",
    date: "2026-10-31",
    title: "The guides, one click from the start",
    items: [
      { kind: "added", text: "The first screen links to the guides for running Python, C and C++ and for flowcharts from code, so you can read how ExecFlow works before you write anything." },
    ],
  },
  {
    version: "0.21.0",
    date: "2026-10-31",
    title: "Short links, and QR codes with the ExecFlow mark",
    items: [
      { kind: "added", text: "Share a file, or files and folders from Choose files, as a short link (/s/...). Your code is encrypted on your device and kept by ExecFlow's server for 1, 30 or 90 days, as you pick; the key stays in the link and never reaches the server." },
      { kind: "added", text: "Code too long for a code link? Share and Choose files now offer a short link instead of only a .zip." },
      { kind: "added", text: "QR codes carry the ExecFlow mark when it fits, and short links make small, easy-to-scan codes." },
      { kind: "changed", text: "Short links are limited per network (300 opened and 50 made an hour), with at most 800 made a day in all, so the free storage stays open for everyone. Short link addresses are never listed by search engines." },
      { kind: "fixed", text: "A code link's code now leaves the address bar as soon as the page opens, in every tab, before any other script runs. A link that can't load says to open the link again." },
      { kind: "fixed", text: "In Choose files, unticking a file while the link is being made no longer gives a link that still holds it." },
      { kind: "fixed", text: "Going offline as you press Make short link says the device is offline, rather than that the link couldn't be made." },
    ],
  },
  {
    version: "0.20.0",
    date: "2026-10-31",
    title: "Python downloads when you first use it",
    items: [
      { kind: "changed", text: "Python (about 14 MB) now downloads the first time you open or run a Python file, with a progress bar, not on every first visit. So ExecFlow opens much faster, especially for C and C++. After that one download, Python works offline too." },
      { kind: "changed", text: "Each Python file is checked against the copy ExecFlow was built with before it is kept. A damaged download is never kept, and Run downloads it again." },
      { kind: "added", text: "Open a Python file offline before Python was ever downloaded, and ExecFlow tells you to connect once, rather than failing." },
    ],
  },
  {
    version: "0.19.0",
    date: "2026-10-31",
    title: "A new finish on the logo",
    items: [
      { kind: "changed", text: "The ExecFlow mark now flows from blue to teal, in the browser tab, the app icon, the side bar, the link preview card, and the credit on Capture snippet and flowchart images. The mark looks the same in every theme." },
      { kind: "fixed", text: "If the device went offline just as ExecFlow was setting up its offline copy, that visit never set it up. It now waits for the connection and sets it up then." },
    ],
  },
  {
    version: "0.18.1",
    date: "2026-10-31",
    title: "The editor arrives in smaller pieces",
    items: [
      { kind: "changed", text: "The colours, folding and suggestions for Python, and for C and C++, now load as their own small downloads with the first file of that language, so the editor's main download is about a third smaller. Files open looking and working as before." },
    ],
  },
  {
    version: "0.18.0",
    date: "2026-10-30",
    title: "Download and share a few files, or a whole folder",
    items: [
      { kind: "added", text: "Download a file from its menu in the file list, exactly as it is saved, or a folder as a .zip that unpacks to that folder. The search has both for the open file." },
      { kind: "added", text: "Choose files to download or share: tick files and whole folders, then download them as one .zip, or share them in one code link." },
      { kind: "added", text: "A code link can carry a folder. Opening it shows each file first, and Add puts them in a new folder at the top, never mixed with your files." },
      { kind: "changed", text: "New code a program writes (a .py, .c, .cpp or header file) waits for you to keep it, since later runs would build it. Data files are saved at once, as before." },
      { kind: "changed", text: "A Python program saves only the files it writes in its own folder, as C and C++ programs already did, and a program from another folder starts with a fresh Python. So a program from a shared folder can't change the files in your other folders." },
    ],
  },
  {
    version: "0.17.0",
    date: "2026-10-30",
    title: "A new C and C++ compiler, with exceptions",
    items: [
      { kind: "changed", text: "C and C++ now build with clang 22 and libc++ 22, up from clang 8. Messages read the way current compilers word them, and ExecFlow still explains the common ones in plain words." },
      { kind: "added", text: "C++ exceptions work: throw, try and catch. An exception nobody catches stops the program, and ExecFlow says so." },
      { kind: "added", text: "Settings offers C23 (c23, gnu23) and C++20 and C++23. A file set to c++2a is now built as C++20." },
      { kind: "changed", text: "The one-time C/C++ download is now 29.3 MB, up from 19.6 MB. It needs Chrome or Edge 137, Firefox 131 or Safari 18.4, or newer; an older browser is told so, and Python still works in it." },
      { kind: "fixed", text: "A program with no main() now says it needs one, instead of building and failing when it starts." },
      { kind: "fixed", text: "The first program that includes <bits/stdc++.h> has more time to prepare it, so a slower computer doesn't stop it halfway." },
    ],
  },
  {
    version: "0.16.0",
    date: "2026-10-30",
    title: "CodeEditor is now ExecFlow",
    items: [
      { kind: "changed", text: "The editor has a new name, ExecFlow: you write code, run it, and see how it flows. Your files, settings and GitHub sync stay just as they were." },
      { kind: "added", text: "A new wordmark beside the mark at the top of every page: Exec in the code font, Flow in blue." },
      { kind: "changed", text: "The link preview picture shown when you share the site, and the 20-second video on the About page, carry the new name." },
      { kind: "added", text: "Settings shows the wordmark beside the version, at the foot." },
    ],
  },
  {
    version: "0.15.0",
    date: "2026-10-30",
    title: "Every theme on show in Settings",
    items: [
      { kind: "changed", text: "Settings opens on the colour themes: 45 themes in 22 families, each with a small preview of code in its own colours, and its light and dark forms side by side." },
      { kind: "added", text: "Search the themes by name, or show only light or only dark ones. The search and the filter stay at the top while you scroll the themes." },
      { kind: "changed", text: "Six themes lead under Start here; the rest follow A to Z, and themes you loaded from a file come last." },
      { kind: "changed", text: "A theme applies the moment you choose it, with the mouse or the arrow keys, and Settings opens on the one you use." },
    ],
  },
  {
    version: "0.14.0",
    date: "2026-10-30",
    title: "A flowchart that fits, with a key to its shapes",
    items: [
      { kind: "changed", text: "The flowchart opens fitted whole in its panel, so you see from Start to the end without scrolling. A very long one stays readable and scrolls down." },
      { kind: "changed", text: "Its controls sit in one bar: the function, zoom out, zoom in, Fit, Steps as text, Export and Full screen." },
      { kind: "added", text: "A key under the flowchart names each shape it uses: start and end, step, input or output, decision, function call, and label." },
      { kind: "fixed", text: "On medium-width screens, a C or C++ file waiting for its one-time download no longer pushes the Run button out of the window." },
    ],
  },
  {
    version: "0.13.0",
    date: "2026-10-30",
    title: "A new editor layout",
    items: [
      { kind: "changed", text: "On wide screens (from 1100 px) the output sits beside your code, with a handle to make either side wider. Narrower screens keep it under the code." },
      { kind: "changed", text: "A rail at the left holds Files, Search, Flowchart, New file, Shortcuts and Settings, and the top bar shows where you are: workspace, folders and file." },
      { kind: "changed", text: "A failed run shows its error as one clear line above the output, and the output's tabs, full screen and hide buttons sit together at its top." },
      { kind: "changed", text: "With no file open, the start page offers one New file button and a short list of other ways to begin." },
      { kind: "added", text: "On phones, a bar at the bottom switches between Files, Code, Output, Problems and Flowchart." },
    ],
  },
  {
    version: "0.12.0",
    date: "2026-10-30",
    title: "A new address: execflow.abhinesh.codes",
    items: [
      { kind: "added", text: "A Move my files button at the old address that copies your files to the new one, after you say yes there. They stay at the old address too." },
      { kind: "changed", text: "The site's new address is execflow.abhinesh.codes. The old address keeps working for now." },
      { kind: "changed", text: "Links to the source code and to issues point to the renamed GitHub repository." },
    ],
  },
  {
    version: "0.11.0",
    date: "2026-10-29",
    title: "Guides for Python, C, C++ and flowcharts, and a clearer Capture snippet",
    items: [
      { kind: "added", text: "Guide pages for Python, C, C++ and turning code into a flowchart, each with real examples, their output and a link that opens the code here." },
      { kind: "added", text: "An About link in the editor, and titles, descriptions and a preview picture for search results and shared links." },
      { kind: "changed", text: "Capture snippet: a large preview, colour choices as pictures, switches for line numbers and the file name, and Copy image always at the bottom." },
      { kind: "changed", text: "What's new: each kind of change has its own colour, and the current release has a light running round its edge." },
      { kind: "fixed", text: "An address that doesn't exist shows a Page not found page instead of opening the editor." },
    ],
  },
  {
    version: "0.10.0",
    date: "2026-10-29",
    title: "New colours, a What's new timeline, and easier Privacy and Terms",
    items: [
      { kind: "changed", text: "The Signal look: your code sits on a card inside a soft frame, the console is dark in light mode too, and the syntax colours are easier to tell apart." },
      { kind: "changed", text: "What's new on the About page is a timeline: each release with its date and what changed, long ones folded, and a list of releases to jump to." },
      { kind: "changed", text: "Privacy and Terms show where you are in a list of sections, let you copy a link to any section, and print as dark text on paper." },
    ],
  },
  {
    version: "0.9.2",
    date: "2026-10-29",
    title: "Clearing a shared computer clears every tab",
    items: [
      { kind: "fixed", text: "Sign out and clear this computer now also empties CodeEditor in the browser's other open tabs, and ends their GitHub sign-in." },
      { kind: "fixed", text: "A GitHub sign-in renewing itself at the moment you sign out can no longer be saved again afterwards." },
    ],
  },
  {
    version: "0.9.1",
    date: "2026-10-29",
    title: "Opens in Brave and with ad blockers",
    items: [{ kind: "fixed", text: "With Brave or an ad blocker, the site no longer says it couldn't start: a blocked visit counter isn't part of the app." }],
  },
  {
    version: "0.9.0",
    date: "2026-10-29",
    title: "Enter picks the top suggestion, and fixes across the app",
    items: [
      { kind: "changed", text: "Enter accepts the top suggestion, with no arrow key needed. If the top suggestion is just the word you typed, Enter makes a new line." },
      { kind: "added", text: "Settings: \"Enter accepts the top suggestion\" can be turned off, so nothing is picked until you press Down or Up." },
      { kind: "fixed", text: "Picking the main suggestion after typing int or void writes the rest of main, instead of a second type." },
      { kind: "added", text: "The About page's 3D scene has a Pause button, and stops if you turn on reduced motion." },
      { kind: "fixed", text: "Flowcharts: a goto into a block shown as one step, and statements under a case inside a nested block, are drawn instead of dropped. PNG and Copy image now look like the chart on screen." },
      { kind: "fixed", text: "Flowcharts: Retry after a slow chart draws the function you picked, not the first one." },
      { kind: "fixed", text: "Code links: Windows line endings are accepted, a long name that is already taken still gets a free one, and a failed Add keeps the dialog open." },
      { kind: "fixed", text: "Settings: clearing a number field keeps its value instead of dropping to the smallest." },
      { kind: "fixed", text: "The launch video's button reads Pause while the video starts and goes away if the video can't play, and Licences opens the licence file even with the app installed." },
      { kind: "fixed", text: "Flowcharts: if a picked function times out again on Retry, the next Retry charts the program's entry point." },
      { kind: "fixed", text: "Adding an example in a read-only tab, or when storage is full, says why instead of failing quietly." },
      { kind: "fixed", text: "Screen readers announce Cmd, not Ctrl, for shortcuts on a Mac." },
      { kind: "changed", text: "Capture snippet previews update faster." },
      { kind: "fixed", text: "Signing out with a second tab open no longer leaves an error in that tab." },
    ],
  },
  {
    version: "0.8.0",
    date: "2026-10-28",
    title: "Code links",
    items: [
      { kind: "added", text: "Share a file as a code link: the code is inside the link itself, so it opens in CodeEditor for anyone, with no account and nothing uploaded." },
      { kind: "added", text: "Opening a code link shows the code first. It's added to your files only when you choose, and it never runs by itself." },
      { kind: "added", text: "Copy a code link with a title (\"Open main.py in CodeEditor\") for documents and mail, or show it as a QR code to scan from a screen." },
      { kind: "changed", text: "Share link starts with the code link, so sharing works without GitHub. A file too long for a link says so." },
      { kind: "fixed", text: "The Share dialog no longer leaves a gap under the code link while it's being made." },
    ],
  },
  {
    version: "0.7.0",
    date: "2026-10-27",
    title: "A calmer workspace, a new Settings, and an About page",
    items: [
      { kind: "changed", text: "A calmer workspace: a full-height side bar with quick actions, quieter tabs, and a command field in the top bar." },
      { kind: "changed", text: "Settings is now grouped into sections, with switches and + and - buttons for the font size." },
      { kind: "changed", text: "Selected text is see-through in every theme, so your code's colours still show." },
      { kind: "changed", text: "Files your program writes are now saved to your files automatically, with a line in Output instead of a question. A program never writes over your code." },
      { kind: "changed", text: "Flowcharts in colour: start and end, decisions, input and output, and calls each have their own, and Yes and No branches are green and red, on connectors with rounded corners." },
      { kind: "fixed", text: "Flowchart arrows meet their boxes cleanly, with no line joining an arrow from the side." },
      { kind: "fixed", text: "The About page opens correctly after an update, even offline, and never shows an old picture or video." },
      { kind: "added", text: "The version number in Settings, and a one-time What's new note after an update." },
      { kind: "added", text: "An About page: what CodeEditor does, a 20-second video, and this list of changes." },
      { kind: "changed", text: "The Privacy page now says the site uses Cloudflare Web Analytics to count visits." },
    ],
  },
  {
    version: "0.6.2",
    date: "2026-10-27",
    title: "Phone tabs fit small screens",
    items: [{ kind: "fixed", text: "On 320 px wide phones the four view tabs fit again, so the page no longer scrolls sideways." }],
  },
  {
    version: "0.6.1",
    date: "2026-10-27",
    title: "Privacy, terms and a sturdier flowchart",
    items: [
      { kind: "added", text: "Privacy and Terms pages, linked from Settings, and every open-source licence at /licenses.txt." },
      { kind: "fixed", text: "If part of the app fails to load, the page now says so and offers Reload, instead of loading forever." },
      { kind: "fixed", text: "A function with hundreds of break and continue lines no longer freezes the page: the chart says it is too big." },
      { kind: "fixed", text: "Functions that share a name (C++ overloads) can each be picked in the Flowchart." },
      { kind: "fixed", text: "Flowchart images keep non-English function names in their file names." },
    ],
  },
  {
    version: "0.6.0",
    date: "2026-10-26",
    title: "Flowcharts",
    items: [
      { kind: "added", text: "A Flowchart tab that draws how your C, C++ or Python code runs. Click a box to jump to its line, or read the steps as a list; it works on phones and full screen." },
      { kind: "added", text: "Export a flowchart as a PNG or SVG image." },
      { kind: "changed", text: "Capture snippet has a new dialog with a full preview." },
    ],
  },
  {
    version: "0.5.1",
    date: "2026-10-26",
    title: "The app icon follows Signal",
    items: [
      { kind: "changed", text: "The app icon and the installed app use the Signal colours." },
      { kind: "changed", text: "Capture snippet and Save as PDF follow the default theme." },
    ],
  },
  {
    version: "0.5.0",
    date: "2026-10-25",
    title: "The Signal look",
    items: [
      { kind: "changed", text: "Signal, a new default look with the Geist typeface." },
      { kind: "changed", text: "Runs, output, the file list, sync and dialogs restyled to match the new look." },
      { kind: "added", text: "Python's first start shows its one-time download as it happens." },
      { kind: "added", text: "When a run stops at the time or output limit, Output says which limit and what to do." },
      { kind: "added", text: "A new file says before it's made when it won't run." },
      { kind: "changed", text: "A C or C++ crash is explained in one plain sentence." },
      { kind: "changed", text: "The Shortcuts list opens with Ctrl+/ only, so typing ? never opens it." },
      { kind: "changed", text: "Connecting GitHub can make a new private repository, and \"Remember on this device\" starts off." },
      { kind: "changed", text: "Sync warns in the top bar until you open a conflict copy, and an edit shows as unsynced at once." },
      { kind: "fixed", text: "On short windows (a phone held sideways, 400% zoom) the page scrolls and nothing covers your code." },
    ],
  },
  {
    version: "0.4.1",
    date: "2026-10-24",
    title: "One command palette at a time",
    items: [{ kind: "fixed", text: "The command palette never opens twice." }],
  },
  {
    version: "0.4.0",
    date: "2026-10-24",
    title: "Share links",
    items: [
      { kind: "added", text: "Share a file: a link to it in your repository, or a secret gist." },
      { kind: "added", text: "Sync with a message of your own." },
      { kind: "changed", text: "Sync commits are named after the files they change." },
    ],
  },
  {
    version: "0.3.1",
    date: "2026-10-23",
    title: "Buttons change colour cleanly",
    items: [{ kind: "fixed", text: "Buttons no longer flash a hard-to-read colour when they change." }],
  },
  {
    version: "0.3.0",
    date: "2026-10-23",
    title: "Sign in with GitHub",
    items: [
      { kind: "added", text: "Sign in with GitHub, instead of pasting a token." },
      { kind: "added", text: "15 more colour themes." },
      { kind: "added", text: "Save as PDF." },
      { kind: "added", text: "Plain-language help for common Python, C and C++ errors." },
    ],
  },
  {
    version: "0.2.1",
    date: "2026-10-23",
    title: "Safari fixes",
    items: [{ kind: "fixed", text: "Fixes for Safari: Capture snippet images are the right width, and the file path above the editor no longer flickers." }],
  },
  {
    version: "0.2.0",
    date: "2026-10-23",
    title: "Command palette and Capture snippet",
    items: [
      { kind: "added", text: "A command palette, example programs and run arguments." },
      { kind: "added", text: "Capture snippet: an image of your code to share." },
      { kind: "added", text: "Suggestions that know the standard libraries and the names in your workspace." },
      { kind: "changed", text: "The Deep Field look, a new icon, and clearer messages when connecting to GitHub fails." },
    ],
  },
  {
    version: "0.1.1",
    date: "2026-10-18",
    title: "Problems keeps your place",
    items: [{ kind: "fixed", text: "The Problems list keeps keyboard focus when it updates." }],
  },
  {
    version: "0.1.0",
    date: "2026-10-18",
    title: "First release",
    items: [
      { kind: "added", text: "Write and run Python, C and C++ in the browser, with nothing to install." },
      { kind: "added", text: "Keep your files in a private GitHub repository." },
    ],
  },
];

const HEADINGS: Record<Kind, string> = { added: "Added", changed: "Changed", fixed: "Fixed" };

/** CHANGELOG.md, in the Keep a Changelog 1.1.0 layout (https://keepachangelog.com/en/1.1.0/). */
export function changelogMarkdown(releases: readonly Release[] = CHANGELOG): string {
  const out = [
    "# Changelog",
    "",
    "Every change to ExecFlow (CodeEditor before 0.16.0) that reached the site, newest first. The format is based on",
    "[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow",
    "[Semantic Versioning](https://semver.org/spec/v2.0.0.html).",
    "",
    "This file is written from `src/about/changelog.ts` by `node scripts/write-changelog.mjs`: edit the data, not this file.",
  ];
  for (const r of releases) {
    out.push("", `## [${r.version}] - ${r.date}`, "", r.title);
    for (const kind of KINDS) {
      const items = r.items.filter((i) => i.kind === kind);
      if (!items.length) continue;
      out.push("", `### ${HEADINGS[kind]}`, "", ...items.map((i) => `- ${i.text}`));
    }
  }
  return `${out.join("\n")}\n`;
}
