# Bookmarks

A private read-later app you host yourself, for free. Save articles from a link, the phone's Share menu or your own email. Read them in a clean, Substack-style layout, highlight in six colours, add comments and keep chosen items available offline. It installs on a phone or computer like an app.

Everything you save stays in **your own Google Drive**. There is no company server in the middle, no account to create with anyone and no cost. This repository holds only the app's code.

## What you get

- **Library** with Unread, Favorites and Process tabs, search, author and type filters, and a Light, Medium and Dark theme.
- **Reader** with highlights (six colours plus comment-only notes), offline copies and a link back to the original.
- **Three ways to save:** paste a link, share a link from your phone (Android), or send an email to your reading-list address from one of your own addresses.
- **Nightly backup** of the whole library to a second Drive folder (one copy, overwritten each night).
- **Private by design:** your articles never touch this repository. The app talks to your own script, and every request needs a secret key only you know.

## Screenshots

All screenshots use the built-in sample articles, not a real library.

### Library

| Desktop | Mobile |
|---|---|
| ![Library on desktop](screenshots/library-desktop.png) | ![Library on mobile](screenshots/library-mobile.png) |

### Reader

| Desktop | Mobile |
|---|---|
| ![Reader on desktop](screenshots/reader-desktop.png) | ![Reader on mobile](screenshots/reader-mobile.png) |

### Highlights and comments

Select text and tap a colour. Tap a highlight to add or read its comment.

| Desktop | Mobile |
|---|---|
| ![Highlights on desktop](screenshots/highlights-desktop.png) | ![Highlights on mobile](screenshots/highlights-mobile.png) |
| ![A comment on desktop](screenshots/comment-desktop.png) | ![A comment on mobile](screenshots/comment-mobile.png) |

### Light, Medium and Dark

One button at the top of the library (and in the reader) cycles through the three themes.

![Library in Light, Medium and Dark on mobile](screenshots/themes-library-mobile.png)

![Reader in Light, Medium and Dark on mobile](screenshots/themes-reader-mobile.png)

![Library in Light, Medium and Dark on desktop](screenshots/themes-library-desktop.png)

![Reader in Light, Medium and Dark on desktop](screenshots/themes-reader-desktop.png)

## How it fits together

| Part | Where it lives | What it does |
|---|---|---|
| The app | This repo, served by GitHub Pages | The page you open on your phone or computer |
| The script (`Code.gs`) | Your own Google Apps Script project | Saves and reads articles, reads your inbox, runs the backup |
| The library | A folder in your Google Drive | Articles, highlights and the list |

Files in this repo:

| File | What it does |
|---|---|
| `index.html` | The whole app: library, reader, highlights and settings |
| `sw.js` | Lets the app open quickly and work offline |
| `manifest.webmanifest` | Makes the app installable and adds it to the Android Share menu |
| `icon-192.png`, `icon-512.png` | The app icon |
| `Code.gs` | The script you paste into Google Apps Script (it is not served by the app) |

## Set it up for yourself

You need a Google account and a GitHub account. A separate Google account just for reading is a good idea, because the script runs with that account's permissions and the email pickup reads its inbox. About 20 minutes.

### 1. Publish the app

1. On GitHub, click **Use this template** or **Fork** (or create a new public repository and upload these files).
2. In your copy, open **Settings, then Pages**. Under "Build and deployment" choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
3. After a minute your app is live at `https://YOUR-USERNAME.github.io/YOUR-REPO/`.

### 2. Create the script

1. Go to [script.google.com](https://script.google.com) while signed in to the Google account that will hold your library. Click **New project** and name it "Bookmarks".
2. Delete the sample code, paste in the whole of `Code.gs`, and click **Save**.
3. Open **Project Settings** (the gear), then **Script properties**, then **Add script property**. Name `SECRET`. Value: a long random text of your own, at least 20 characters. This is your key. Keep it in a password manager and never paste it into a document, a chat or this repository.
4. Back in the editor, choose the function **`setup`** in the toolbar and click **Run**. Google asks for permission. Click through (see "The unverified-app screen" below). This creates an empty folder called "Bookmarks" in your Drive.

### 3. Deploy it as a web app

1. Click **Deploy, then New deployment**. Under the gear choose **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

"Anyone" means anyone who has the link can reach the script, but nothing is returned without your key. Use a long key and keep the link private.

### 4. Connect the app

Open your app's address, paste the Web app URL and your key when it asks, and click connect. Both are stored only in that browser. On a phone, use the browser menu to **Install app** (or Add to Home screen). Repeat the connect step on each device.

### 5. Optional: save from your email

1. In the script editor run the function **`authorizeGmail`** and allow access. Then deploy a new version (see "Updating the script").
2. In **Project Settings, Script properties**, add `ALLOWED_SENDERS`: your own email addresses, separated by commas. Only email from these addresses is saved. If it is empty, no email is picked up.
3. Forward or send a message (or just a link) to the Google account's inbox from one of those addresses, then press **Sync** in the app.

### 6. Optional: nightly backup

Run the function **`installDailyBackup`** once and allow access. It keeps one mirror of your library in a Drive folder called "Bookmark backup", refreshed around 3 am and overwritten each time. To restore, copy its contents back into the "Bookmarks" folder.

### The unverified-app screen

Because the script is yours and unpublished, Google shows "Google hasn't verified this app". Click **Advanced**, then **Go to Bookmarks (unsafe)**, tick **every** permission box and allow. Leaving a box unticked later causes errors such as "You do not have permission to call UrlFetchApp.fetch".

## Updating

- **The app:** replace the changed files in your repository, wait a minute, then open the app and refresh **twice**. The first refresh fetches the new version, the second shows it. The version is in the app's settings.
- **The script:** paste the new `Code.gs`, click Save, then **Deploy, Manage deployments, the pencil, Version: New version, Deploy**. The link stays the same.
- On a phone, do not use "Clear site data" to force an update. It removes the saved link, the key and your offline copies.

## Using it

- Tap the **+** to paste a link. On Android, share a link to **Bookmarks** from any app.
- Right-click a cover (desktop) or press and hold (phone) for Move to, Available offline and Delete.
- The magnifier and funnel at the end of the tabs open search and the author and type filters.
- Select text in the reader to highlight. Colours: red To do, orange Keep, yellow Inspiration, green Writing, blue Research, purple Question.
- Items are sorted by the article's own date, newest first.

## Good to know

- **Subscriber-only posts** (Substack and similar) are saved as the public preview only. The script reads what a logged-out visitor sees.
- **iPhone and iPad** can install the app (Share, Add to Home Screen) but cannot add it to the Share menu. Paste links with the + instead.
- **Android Share menu:** after installing, Android can take a day to notice. Reinstalling the app from the browser speeds it up.
- **Pages that block readers** are saved as a link with a note saying why.
- Deleted items go to the Drive trash for about 30 days.

## Security

- This repository must never contain your script link, your key, your email addresses or any article. Do not commit them.
- Turn on two-step verification on both the Google and the GitHub account.
- The script checks the key on every request, compares it in constant time and refuses keys shorter than 20 characters.
- Saved pages are rebuilt from a short list of safe tags. Scripts, styles, forms and frames are dropped, and only `https` links and images are kept.
- Pictures and covers are loaded from the original sites when you open an article, so those sites can see the request.
- Email from addresses that are not in `ALLOWED_SENDERS` is ignored, and mail that fails Google's sender check is ignored too.

## Troubleshooting

| What you see | What to try |
|---|---|
| "Could not connect" | Open the link alone in a tab. It should show plain text, not a sign-in page. It must end in `/exec`, access must be "Anyone", and the key must match exactly with no spaces. |
| Permission error on saving a link | Run `authorizeGmail` again, tick every permission box and deploy a new version. If it persists, remove the app under your Google account's third-party connections and authorize again. |
| "This page could not be read automatically" | The note under the title says why. Try again later, or open the original. |
| Email is not picked up | Check `ALLOWED_SENDERS` has the sender's exact address, then press Sync. Ignored mail gets the Gmail label `bookmarks-skipped`. Remove the label to try again. |
| The app did not update | Refresh twice and check the version in settings. |

## Credits

Fonts embedded in `index.html`: Instrument Sans, Instrument Serif and Spectral, all under the SIL Open Font License.
