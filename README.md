# Massar Voice — score entry for Massar NotesCC exports

```
npm install
npm run dev      # http://localhost:5174 — open in Chrome or Edge
npm test         # unit + file-integrity tests (needs the .xlsx files in test/fixtures/)
```

## Use
1. Drop Massar `export_notesCC_*.xlsx` files on the page — one tab per class.
2. Pick the exam column (الفرض الأول / الثاني / الثالث / الأنشطة).
3. Enter scores by voice (🎤 استماع) or by typing, then **💾 حفظ في الملف**.
   Only the edited score cells change; everything else in the file stays byte-identical.

### Saving into the original file
- **Chrome / Edge on a computer:** open the files with **+ ملفات** (or drag them onto the page) and allow
  editing when asked. **💾 حفظ في الملف** then overwrites the original file — same folder, same name.
  The app remembers the file after a reload (Chrome may ask to allow editing again: click 💾 once).
- **💾 حفظ الكل** (shown when 2+ classes are open) saves every class with unsaved scores at once, each into
  its own original file (or a downloaded copy where that isn't possible), then shows one summary.
- If the file changed on disk since you opened it (e.g. a new Massar export), the app asks before overwriting.
- If the file is open in Excel, saving fails with a message: close it in Excel and save again.
- **Phones, Firefox, Safari** can't write to files: the button becomes **⬇ تنزيل نسخة** and downloads a copy
  with the same name.

The session (files, scores, learned names) autosaves in the browser.

### Phone ⇄ computer: real-time sync
1. On the PC, open the Massar files, tap **🔗 ربط** → **إنشاء ربط جديد**. A QR code appears.
2. Scan it with the phone's camera. The site opens on the phone and asks to link → **تأكيد**.
   The classes and scores appear on the phone.
3. Enter scores on either device: they show up on the other one within a second or two.
   No internet? Scores are kept on the device and sent when the connection is back.
4. On the PC, **💾 حفظ في الملف** writes everything into the original Excel file.

- **Encrypted end to end.** The QR code / link holds a random key that never leaves your devices (it is in the
  URL `#fragment`, which browsers don't send to servers). Every class file, score and learned name is
  AES-GCM encrypted before it is sent; the database only stores unreadable text. Don't share the link.
- Both devices need the same version of the app: when a newer one is online, a yellow bar offers «تحديث».
- Each cell keeps the time of its last change, linked or not. While linked, the newest change wins.
- The first time a class meets a link (or when its file is reopened), everything is compared, including scores
  that are only inside the Excel files. Missing scores are filled in on both sides; when the two devices have
  different scores for the same cell, the app asks which one to keep and changes nothing until you answer.
- Closing a class tab on one device doesn't delete it elsewhere (and it won't be downloaded again there).
- **📤 إرسال كملف** (in the 🔗 dialog) still exports everything as a `.json` file for use without internet;
  open it on the other device with **+ ملفات**.

#### Setting up sync (once, by the site owner)
Uses a free Firebase project (Realtime Database + anonymous sign-in).
1. [console.firebase.google.com](https://console.firebase.google.com) → **Create a project** (Google Analytics not needed).
2. **Build → Authentication → Get started → Sign-in method → Anonymous → Enable**.
3. **Build → Realtime Database → Create database** → location *Belgium (europe-west1)* → **locked mode**.
4. In the database's **Rules** tab, paste the contents of [`database.rules.json`](database.rules.json) → **Publish**.
5. **Project settings (⚙) → Your apps → Web (`</>`)** → register an app (no Hosting) → copy the `firebaseConfig`
   values into [`src/sync/config.ts`](src/sync/config.ts). These values are public by design; access is
   limited by the rules and all data is encrypted.

Dev: `npx firebase-tools emulators:start --only database,auth --project demo-massar` (with a `firebase.json`
pointing at `database.rules.json`), then open `http://localhost:5174/?emu`.

### 🔢 Name by voice, score by hand (default)
1. Tap 🎤 and say only the name (or «رقم 5»).
2. **Phone / tablet:** a number pad docked at the bottom (like the phone keyboard) opens for that student.
   **Computer:** no pad — the student's cell in the table becomes an input with the cursor in it; type on the keyboard / numpad and press Enter.
   It opens as soon as the name is recognised, while you are still speaking. Said the wrong name? Say the right one before typing — it switches.
3. Type the score (on the phone pad, `.25 / .5 / .75` keys add quarters).
   **The first key stops listening**, so nothing said around you can change the student while you type.
4. **✓** (phone) or **Enter** (computer) writes it — replacing an existing score still asks — and listening
   starts again for the next name. Esc / ✕ cancels.
- Tapping a student in the list does the same. An unknown spoken name asks you to tap the right student once.
- Tap 🔢 to switch back to saying name + score by voice.
- **Done students are hidden.** A student who already has a score in the selected exam disappears from the
  list and can't be called by voice: saying their name shows «عنده نقطة» instead of falling back to a
  similar name. With twins, «بوزيدي» alone goes to the one still without a score. «رقم 5» keeps the original
  numbers. **👁 إظهار الكل** shows everyone again (and lets voice reach them to change a score).

### 🔎 Find a student in any class
Tap **🔎** in the header, then type part of a name or tap 🎤 and say it. Every open or synced class is
searched (Arabic or Latin letters, small mistakes accepted). Tap a result: the student's class opens on the
first exam with their score highlighted, even when students who already have a score are hidden. While the
search is open, nothing you say can enter a score.

### 📊 الإحصائيات (statistics)
Tap **📊 الإحصائيات** in the header (shown once a class is open). Computed live from every open
or synced class, and updated after every entry.
- **Overview:** one ring for all entries (classes × 4 columns), then one card per class with a bar per exam
  (`31/38 · 82%`; red < 50 %, orange 50–99 %, green ✓ at 100 %) and the number of students with 10 or more in each فرض.
  Least complete classes come first. Tap a card for its details.
- **Done or to review:** each class has a button, red «للمراجعة» until you tap it, green «✓ منتهٍ» when you are
  satisfied with its scores. It is your own mark (never set automatically, not written to Excel) and syncs between devices.
- **Class details:** exam tabs; progress and the list of students without a score (tap one → straight to
  entering their score); completion and success rate (≥ 10) side by side; average, median, highest, lowest and absents; the score
  distribution (0–5 … 16–20); top 5 and students under 10; the class average from فرض 1 → 2 → 3; a sortable
  table of every student's scores and global score (red < 10, green ≥ 14, empty cells hatched).
  A score of 0 is solid purple, here and in the entry table.
- **Global score (المعدل):** (average of the فروض × 3 + الأنشطة) / 4, with normal rounding to 2 decimals. It uses the
  فروض entered so far; without الأنشطة (or without any فرض) it is shown in grey as temporary. Not written to Excel.
- **Change a score:** tap it in the table (number pad on a phone; in the cell on a computer, where Enter saves and
  goes to the next student). Empty = clear. «↶ تراجع» undoes.
- **🧮 حساب:** fill one column from others: average, highest score, or bonus points. Every result is shown before
  anything is written; students missing a score are skipped; existing scores are kept unless you choose to replace
  them. Results get normal rounding to 2 decimals (not to 0.25). One «↶ تراجع» undoes the whole calculation.
- The phone's back button goes back inside the dashboard.
- "Done" = a score or an absence; absents are left out of averages. The app doesn't read or mark absences
  in Massar files yet, so the absents tile shows 0 for now.

### Saying / typing an entry
| Example | Meaning |
|---|---|
| `بوزيدي عثمان خمسطاش ونص` | name + score (15.50) |
| `رقم 5 تلطاش لا ربع` · typed `#5 12.75` | student #5 in the list + score |
| `بوزيدي عثمان` … then `19` | name first, score next |
| `بوزيدي 15` (twins) | numbered choice → say `واحد` / `جوج` / `تلاتة` or press 1/2/3 |

Scores: Darija/MSA words or digits, `و ربع` +.25, `و نص` +.50, `لا ربع` −.25; must be 0–20 in steps of .25.
An empty cell is written immediately; replacing an existing score asks first.
If a spoken name isn't found, click the right student once — that heard text is remembered for the class.

### Voice commands (whole utterance only)
| Say | Action |
|---|---|
| واخا | confirm a replacement |
| لا | cancel replacement / choice |
| واحد / جوج / تلاتة | choose 1/2/3 (only while a choice is open) |
| رجع | undo last entry |
| شكون بقا | show students without a score |
| فرض الأول / فرض تاني / فرض تالت / الأنشطة | switch exam column |
| حبس | stop listening |
| سجل | export |
| عاود | restart listening — also works at the end of a stuck phrase («… عاود») |

### Noisy places (café, classroom)
- **✋ Push-to-talk:** tap ✋ once, then hold the mic button (or Space) while you speak.
  Only what you say while holding is heard. On phones the button is big at the bottom of the screen.
- No need to wait for a pause: a complete «name/رقم + score» that stays the same for ~1 s is used right away.
- Background chatter is ignored quietly: long sentences, low-confidence results, unknown words without a score.
- A doubtful name match asks «هل تقصد …؟» — say واخا or لا.
- «ونص» / «و ربع» / «لا ربع» said right after an entry corrects it if Chrome cut it off.
- Stuck on noise? Say «عاود» or tap ↻. The app also restarts by itself after 12 s without a result.
- The microphone is opened with noise suppression and echo cancellation where the browser allows it.

Speech recognition is done by the browser's online service (Google for Chrome, Microsoft for Edge).

## Notes
- Code: `src/xlsx/massar.ts` (surgical export), `src/score/darija.ts` (score parser),
  `src/match/` (name + number matching), `src/voice/` (recognizer, interpretation, commands).
- `test/fixtures/*.xlsx` contain real student data and are git-ignored.
