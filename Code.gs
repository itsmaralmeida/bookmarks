/**
 * Bookmarks: Google Apps Script web app (storage side).
 *
 * What it does: keeps your library in a Drive folder and answers the reader app.
 * Everything is checked against a secret key that only you know.
 *
 * Setup (once):
 *  1. Project Settings (gear icon) > Script properties > Add script property.
 *     Name: SECRET   Value: a long random text of your own (at least 20 characters).
 *     Do not paste it into any chat or document.
 *  2. Pick the function setup in the toolbar and press Run. Allow access to Drive when asked.
 *     This creates your empty library folder "Bookmarks" in Drive.
 *     (Optional: setupTest fills it with six sample articles to try the app. Never run it once you have saved items.)
 *  3. Deploy > New deployment > type Web app.
 *     Execute as: Me.  Who has access: Anyone.  Press Deploy and copy the Web app URL.
 *  4. Paste that URL and your key into the reader app the first time it asks.
 *  5. For Gmail: pick the function authorizeGmail and press Run. Allow access. Then deploy a new version.
 *
 *  6. Allowed senders: Project Settings > Script properties > add ALLOWED_SENDERS with your own email addresses, separated by commas.
 *     Only emails from these addresses are saved. Without it, no email is picked up.
 *  7. Nightly backup (optional): pick the function installDailyBackup and press Run. Allow access. Then deploy a new version.
 *
 * After you change this code later: Deploy > Manage deployments > pencil icon > Version: New version > Deploy.
 */

var FOLDER_NAME = 'Bookmarks';
var STATUSES = ['unread', 'favorite', 'process'];
var TOMBSTONE_DAYS = 90;

/* ---------- entry points ---------- */

function doGet() {
  return json_({ ok: true, name: 'bookmark' });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    var secret = prop_('SECRET');
    if (!secret || secret.length < 20 || !same_(String(req.key || ''), secret)) {
      return json_({ ok: false, error: 'denied' });
    }
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      out = route_(req);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    console.error(String(err && err.stack || err));
    out = { ok: false, error: 'error' };
  }
  return json_(out);
}

function route_(req) {
  if (req.action === 'list') {
    return { ok: true, items: readJson_(root_(), 'index.json', []) };
  }
  if (req.action === 'get') {
    var id = checkId_(req.id);
    var items = readJson_(root_(), 'index.json', []);
    var item = null;
    for (var i = 0; i < items.length; i++) { if (items[i].id === id) { item = items[i]; } }
    if (!item) { return { ok: false, error: 'missing' }; }
    var f = sub_('articles').getFilesByName(id + '.html');
    if (!f.hasNext()) { return { ok: false, error: 'missing' }; }
    var state = readJson_(sub_('state'), id + '.json', { highlights: [] });
    return { ok: true, item: item, html: f.next().getBlob().getDataAsString(), highlights: state.highlights || [] };
  }
  if (req.action === 'highlights') {
    var hid = checkId_(req.id);
    var hs = readJson_(sub_('state'), hid + '.json', { highlights: [] });
    return { ok: true, highlights: hs.highlights || [] };
  }
  if (req.action === 'push') {
    return push_(req.ops || []);
  }
  if (req.action === 'sync') {
    try {
      var r = syncMail_();
      var fixedAuthors = 0;
      try { fixedAuthors = repairAuthors_(); } catch (e2) { console.error(String(e2)); }
      return { ok: true, added: r.added, problems: r.problems.length, more: r.more, fixed: fixedAuthors, skipped: r.skipped || 0, nosenders: !!r.nosenders };
    } catch (err) {
      console.error(String(err && err.stack || err));
      return { ok: false, error: /authori|permission/i.test(String(err)) ? 'gmail' : 'error' };
    }
  }
  if (req.action === 'add') {
    var list = readJson_(root_(), 'index.json', []);
    var res = saveUrl_(req.url, list, '', null);
    if (res.item) {
      list.unshift(res.item);
      writeJson_(root_(), 'index.json', list);
      return { ok: true, added: 1, id: res.item.id, title: res.item.title };
    }
    if (res.existing) { return { ok: true, added: 0, title: res.existing.title }; }
    return { ok: false, error: res.error || 'error' };
  }
  return { ok: false, error: 'unknown' };
}

/* ---------- push: status changes, highlights, deletes ---------- */

function push_(ops) {
  var rootFolder = root_();
  var items = readJson_(rootFolder, 'index.json', []);
  var byId = {};
  items.forEach(function (it) { byId[it.id] = it; });
  var merged = {};
  var changedIndex = false;
  var stateFolder = sub_('state');

  ops.forEach(function (op) {
    if (!op || typeof op !== 'object') { return; }
    var id = checkId_(op.id);
    if (op.type === 'status') {
      var it = byId[id];
      if (it && STATUSES.indexOf(op.status) >= 0 && Number(op.at || 0) >= Number(it.statusAt || 0)) {
        it.status = op.status;
        it.statusAt = Number(op.at || 0);
        changedIndex = true;
      }
    } else if (op.type === 'highlights') {
      if (!byId[id]) { return; }
      var state = readJson_(stateFolder, id + '.json', { highlights: [] });
      var next = mergeHighlights_(state.highlights || [], cleanHighlights_(op.highlights));
      writeJson_(stateFolder, id + '.json', { highlights: next });
      merged[id] = next;
    } else if (op.type === 'delete') {
      if (byId[id]) {
        delete byId[id];
        changedIndex = true;
        trashByName_(sub_('articles'), id + '.html');
        trashByName_(stateFolder, id + '.json');
        delete merged[id];
      }
    }
  });

  if (changedIndex) {
    items = items.filter(function (it) { return byId[it.id]; });
    writeJson_(rootFolder, 'index.json', items);
  }
  return { ok: true, items: items, merged: merged };
}

function cleanHighlights_(list) {
  var out = [];
  (Array.isArray(list) ? list : []).forEach(function (h) {
    if (!h || typeof h.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(h.id)) { return; }
    out.push({
      id: h.id,
      color: String(h.color || 'yellow').slice(0, 12),
      comment: String(h.comment || '').slice(0, 4000),
      quote: String(h.quote || '').slice(0, 4000),
      prefix: String(h.prefix || '').slice(0, 80),
      suffix: String(h.suffix || '').slice(0, 80),
      start: Number(h.start || 0),
      created: Number(h.created || 0),
      updated: Number(h.updated || 0),
      deleted: h.deleted ? true : false
    });
  });
  return out;
}

// Same rule on every device: the newest edit of each highlight wins, deletes are kept as markers.
function mergeHighlights_(a, b) {
  var map = {};
  a.forEach(function (h) { map[h.id] = h; });
  b.forEach(function (h) {
    var x = map[h.id];
    if (!x || Number(h.updated || 0) > Number(x.updated || 0)) { map[h.id] = h; }
  });
  var cutoff = Date.now() - TOMBSTONE_DAYS * 86400000;
  return Object.keys(map).map(function (k) { return map[k]; }).filter(function (h) {
    return !(h.deleted && Number(h.updated || 0) < cutoff);
  });
}

/* ---------- setup (run once, run again to reset the samples) ---------- */

/** Run once on a new install: creates your empty library folder in Drive. Safe to run again (it never erases anything). */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var folder = null;
  var id = props.getProperty('FOLDER_ID');
  if (id) {
    try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder(FOLDER_NAME);
    props.setProperty('FOLDER_ID', folder.getId());
  }
  sub_('articles');
  sub_('state');
  if (!folder.getFilesByName('index.json').hasNext()) { writeJson_(folder, 'index.json', []); }
  console.log('Your library folder is ready: ' + folder.getUrl());
  var secret = props.getProperty('SECRET');
  if (!secret || secret.length < 20) {
    console.log('Reminder: add the script property SECRET (at least 20 characters) before you deploy.');
  }
}

/** Optional: fills the library with six sample articles to try the app. It refuses to run once you have saved items of your own. */
function setupTest() {
  var props = PropertiesService.getScriptProperties();
  var existingId = props.getProperty('FOLDER_ID');
  if (existingId) {
    try {
      var existing = readJson_(DriveApp.getFolderById(existingId), 'index.json', []);
      var real = existing.filter(function (it) { return !/^s\d$/.test(it.id); });
      if (real.length) {
        console.log('Stopped: your library has ' + real.length + ' saved items. Running setupTest again would erase them.');
        return;
      }
    } catch (e) { /* no folder yet: carry on */ }
  }
  var folder = null;
  var id = props.getProperty('FOLDER_ID');
  if (id) {
    try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; }
  }
  if (!folder) {
    folder = DriveApp.createFolder(FOLDER_NAME);
    props.setProperty('FOLDER_ID', folder.getId());
  }
  trashAll_(sub_('articles'));
  trashAll_(sub_('state'));
  var samples = samples_();
  var index = [];
  samples.forEach(function (s) {
    var html = s.html;
    folder.getFoldersByName('articles').next().createFile(s.item.id + '.html', html, 'text/html');
    index.push(s.item);
  });
  writeJson_(folder, 'index.json', index);
  var secret = props.getProperty('SECRET');
  console.log('Folder ready: ' + folder.getUrl());
  if (!secret || secret.length < 20) {
    console.log('Reminder: add the script property SECRET (at least 20 characters) before you deploy.');
  }
}

function samples_() {
  var today = new Date();
  function day(n) {
    var d = new Date(today.getTime() - n * 86400000);
    return Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
  }
  function item(id, author, type, title, prev, n, status, img) {
    return { id: id, author: author, type: type, title: title, prev: prev, date: day(n), status: status, statusAt: 0, img: img };
  }
  function article(title, by, paras) {
    var h = '<h1>' + esc_(title) + '</h1><p class="by">' + esc_(by) + '</p>';
    paras.forEach(function (p) { h += '<p>' + esc_(p) + '</p>'; });
    return h;
  }
  var art = 'data:image/svg+xml;base64,' + Utilities.base64Encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 150"><rect width="640" height="150" rx="10" fill="#eef1f5"/>' +
    '<g fill="#cdd5df"><rect x="40" y="30" width="70" height="90"/><rect x="130" y="45" width="70" height="75"/><rect x="220" y="62" width="70" height="58"/><rect x="310" y="78" width="70" height="42"/><rect x="400" y="94" width="70" height="26"/></g>' +
    '<g><rect x="40" y="30" width="70" height="6" fill="#e5484d"/><rect x="130" y="45" width="70" height="6" fill="#f08a24"/><rect x="220" y="62" width="70" height="6" fill="#2fa66a"/><rect x="310" y="78" width="70" height="6" fill="#3b82f6"/><rect x="400" y="94" width="70" height="6" fill="#8b5cf6"/></g>' +
    '<text x="500" y="76" font-family="sans-serif" font-size="14" fill="#5b6878">each pass keeps one</text><text x="500" y="96" font-family="sans-serif" font-size="14" fill="#5b6878">sentence, drops the rest</text></svg>');

  var essay =
    '<h1>Why I save more than I read</h1><p class="by">Sample essay written for this test · 4 min read</p>' +
    '<p>Every Sunday I open my reading list and feel a small pang. Forty-one links, three newsletters I swore I would finish, and a long article about tide tables that I saved because the title made me curious. The list does not shrink. It grows by about nine items a week.</p>' +
    '<p>For a long time I treated that as a failure of discipline. Then I noticed something odd. The things I <em>did</em> finish were rarely the things I had saved first. They were the things I stumbled on at the right moment, when a question was already open in my head. <strong>Saving is not reading.</strong> Saving is buying a ticket to a future version of me who might care.</p>' +
    '<h2>The quiet part</h2>' +
    '<p>Most of the value is in the quiet part, the minute after you finish. You look up, the page is still open, and one sentence is still ringing. If you mark it then, with a color and a few words about why, you have kept the thing that mattered and thrown away the rest.</p>' +
    '<blockquote><p>A highlight without a reason is just decoration.</p></blockquote>' +
    '<p>So I started writing the reason in the same moment. Red for things I have to do. Orange for ideas worth keeping. Yellow for pure inspiration. Green for sentences I want to write like. Blue for research on the people I write for, and purple for questions and the places where I disagree.</p>' +
    '<figure><img src="' + art + '" alt="Sample illustration of a pile of saved links shrinking after each is marked"><figcaption>Sample illustration, made up for this test.</figcaption></figure>' +
    '<h2>What changed</h2>' +
    '<p>Three things. First, the list stopped feeling like debt, because each saved item had a small job. Second, I deleted faster. If a piece gave me nothing in the first two minutes, it left. Third, when I sat down to write, I had a drawer of exact sentences instead of vague memories.</p>' +
    '<ul><li>Mark one sentence, not the whole page.</li><li>Write the reason before you move on.</li><li>Delete anything that gave you nothing.</li></ul>' +
    '<p>There is still one thing I have not solved: the sentences that only matter later. A line about patience that meant nothing in March can be the whole point in October. So I keep a few of those, and I leave the quiet part of the note open on purpose.</p>' +
    '<p>If you want the long version of this idea, the notes on <a href="https://example.com/">a sample page that goes nowhere</a> go deeper.</p>';

  return [
    { item: item('s1', 'Maya Ortiz', 'substack', 'Why I save more than I read', 'Saving is not reading. The value is in the minute after you finish.', 1, 'unread', true), html: essay },
    { item: item('s2', 'Daniel Weiss', 'email', 'Thursday notes: three small experiments', 'This week I tried a shorter welcome email, a plain-text offer and a one-question survey.', 2, 'unread', false),
      html: article('Thursday notes: three small experiments', 'Sample newsletter written for this test', [
        'This week I tried three small things. A welcome email that fits on one screen. An offer sent as plain text instead of a designed layout. And a survey with a single question.',
        'The short welcome got more replies than the long one, and the replies were warmer. People answered the question they were actually asked.',
        'The plain-text offer got fewer clicks and more conversations. I will keep it for the people who already know me.',
        'The one-question survey was the surprise. Almost everyone who opened it answered, and the answers were more specific than anything a long form ever gave me.']) },
    { item: item('s3', 'Priya Nair', 'blog', 'How I rewrote my sales page in one afternoon', 'I stopped adding sections and started cutting them.', 2, 'unread', true),
      html: article('How I rewrote my sales page in one afternoon', 'Sample blog post written for this test · 3 min read', [
        'I stopped adding sections and started cutting them. The page got shorter and the replies got longer.',
        'I began with one question for each block: what would the reader miss if this were gone? If the answer was nothing, the block went.',
        'What stayed was the promise at the top, three short proofs, and one plain next step. Everything else was me being nervous in public.',
        'The next week, the people who wrote to me started their messages with their own problem instead of a question about price.']) },
    { item: item('s4', 'Tomás Ribeiro', 'blog', 'Notes on writing in a second language', 'My sentences got shorter and, oddly, clearer.', 9, 'favorite', true),
      html: article('Notes on writing in a second language', 'Sample blog post written for this test · 2 min read', [
        'My sentences got shorter and, oddly, clearer. I can no longer hide behind a clever construction because I do not own any.',
        'What carried over: knowing what I wanted to say before I started. What did not: jokes.',
        'I now draft in the simplest words I have and only then look for better ones. Most of the time the simple ones stay.']) },
    { item: item('s5', 'Sam Okafor', 'substack', 'Sentences worth stealing, volume four', 'A collection of openings, turns and endings from the writers I reread.', 13, 'favorite', true),
      html: article('Sentences worth stealing, volume four', 'Sample newsletter written for this test', [
        'This is a made-up collection, so there are no real quotes here. Imagine a list of openings that start in the middle of a scene.',
        'The pattern I notice is that the best ones name one concrete thing in the first line and one feeling by the third.',
        'When I copy a sentence out by hand, I learn its rhythm. When I only read it, I keep the idea and lose the music.']) },
    { item: item('s6', 'Marcus Hale', 'substack', 'Research before the offer, or after?', 'I used to interview first. Now I sell a small test first.', 17, 'process', true),
      html: article('Research before the offer, or after?', 'Sample newsletter written for this test · 3 min read', [
        'I used to interview first. Now I sell a small test first and interview the people who say yes.',
        'People who say yes can tell you what made them say it. People who say no usually give a polite answer that teaches you little.',
        'The order matters less than the habit: write down their exact words, and build the next version from those, not from your memory of them.']) }
  ];
}

/* ---------- helpers ---------- */

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function root_() {
  var id = prop_('FOLDER_ID');
  if (!id) { throw new Error('Run setup first.'); }
  return DriveApp.getFolderById(id);
}

function sub_(name) {
  var r = root_();
  var it = r.getFoldersByName(name);
  return it.hasNext() ? it.next() : r.createFolder(name);
}

function readJson_(folder, name, fallback) {
  var it = folder.getFilesByName(name);
  if (!it.hasNext()) { return fallback; }
  return JSON.parse(it.next().getBlob().getDataAsString());
}

function writeJson_(folder, name, obj) {
  var s = JSON.stringify(obj);
  var it = folder.getFilesByName(name);
  if (it.hasNext()) { it.next().setContent(s); } else { folder.createFile(name, s, 'application/json'); }
}

function trashByName_(folder, name) {
  var it = folder.getFilesByName(name);
  while (it.hasNext()) { it.next().setTrashed(true); }
}

function trashAll_(folder) {
  var it = folder.getFiles();
  while (it.hasNext()) { it.next().setTrashed(true); }
}

function checkId_(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) { throw new Error('bad id'); }
  return id;
}

function same_(a, b) {
  if (a.length !== b.length) { return false; }
  var r = 0;
  for (var i = 0; i < a.length; i++) { r |= a.charCodeAt(i) ^ b.charCodeAt(i); }
  return r === 0;
}

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- intake: Gmail and "Add link" ---------- */

var INTAKE = {
  DAYS: 30,                 // first run looks back this many days
  LABEL_DONE: 'bookmarks-saved',
  LABEL_FAILED: 'bookmarks-failed',
  LABEL_SKIPPED: 'bookmarks-skipped',
  THREADS_PER_PRESS: 6,     // each Sync press saves at most this many email conversations
  MAX_MS: 150000,           // and stops after about 2.5 minutes
  MAX_IMAGES: 12,
  MIN_IMAGE_BYTES: 8192,    // smaller pictures are logos, icons and tracking pixels: dropped
  MAX_IMAGE_BYTES: 700000,  // bigger ones stay as links to the original picture
  MAX_TOTAL_BYTES: 6000000,
  COVER_MIN_BYTES: 30000,
  KEEP_SEEN: 4000
};

var ALLOWED_TAGS = {
  a: 1, abbr: 1, b: 1, blockquote: 1, br: 1, code: 1, div: 1, em: 1, figure: 1, figcaption: 1,
  h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, hr: 1, i: 1, img: 1, li: 1, ol: 1, p: 1, pre: 1,
  s: 1, span: 1, strong: 1, sub: 1, sup: 1, u: 1, ul: 1
};
var TABLE_TAGS = { table: 1, tbody: 1, thead: 1, tfoot: 1, tr: 1, td: 1, th: 1 };

/** Run this once by hand in the editor: it asks Google for permission to read Gmail. */
function authorizeGmail() {
  var n = GmailApp.search('in:inbox', 0, 1).length;
  console.log('Gmail access works. Now deploy a new version (Deploy > Manage deployments > pencil > New version).');
  return n;
}

/** Saves new emails as articles. Returns { added, problems, more }. */
function syncMail_() {
  var started = Date.now();
  var allowed = allowedSenders_();
  if (!allowed.length) { return { added: 0, problems: [], more: false, skipped: 0, nosenders: true }; }
  var folder = root_();
  var items = readJson_(folder, 'index.json', []);
  var seen = readJson_(folder, 'seen.json', []);
  var seenMap = {};
  seen.forEach(function (id) { seenMap[id] = true; });
  var done = getOrCreateLabel_(INTAKE.LABEL_DONE);
  var failed = getOrCreateLabel_(INTAKE.LABEL_FAILED);
  var skippedLabel = getOrCreateLabel_(INTAKE.LABEL_SKIPPED);
  var query = 'newer_than:' + INTAKE.DAYS + 'd -label:' + INTAKE.LABEL_DONE + ' -label:' + INTAKE.LABEL_FAILED + ' -label:' + INTAKE.LABEL_SKIPPED +
    ' -in:sent -in:drafts -in:trash -in:spam -subject:"Forwarding Confirmation"';
  var threads = GmailApp.search(query, 0, INTAKE.THREADS_PER_PRESS + 1);
  var more = threads.length > INTAKE.THREADS_PER_PRESS;
  threads = threads.slice(0, INTAKE.THREADS_PER_PRESS);
  var added = 0;
  var skipped = 0;
  var problems = [];

  for (var i = 0; i < threads.length; i++) {
    if (Date.now() - started > INTAKE.MAX_MS) { more = true; break; }
    var thread = threads[i];
    try {
      var msgs = thread.getMessages();
      var keptAny = false;
      var skippedAny = false;
      for (var j = 0; j < msgs.length; j++) {
        var mid = msgs[j].getId();
        if (seenMap[mid] || msgs[j].isInTrash()) { continue; }
        seenMap[mid] = true;
        seen.push(mid);
        if (!senderAllowed_(msgs[j], allowed)) { skipped++; skippedAny = true; continue; }
        keptAny = true;
        var item = saveMessage_(msgs[j], items);
        if (item) { items.unshift(item); added++; }
      }
      thread.addLabel(skippedAny && !keptAny ? skippedLabel : done);
    } catch (e) {
      thread.addLabel(failed);
      problems.push(String(thread.getFirstMessageSubject()).slice(0, 80));
    }
  }
  if (seen.length > INTAKE.KEEP_SEEN) { seen = seen.slice(seen.length - INTAKE.KEEP_SEEN + 1000); }
  writeJson_(folder, 'seen.json', seen);
  writeJson_(folder, 'index.json', items);
  return { added: added, problems: problems, more: more, skipped: skipped };
}

/** The addresses you allow, from the script property ALLOWED_SENDERS (lower case, one or more, separated by commas or spaces). */
function allowedSenders_() {
  return String(prop_('ALLOWED_SENDERS') || '').toLowerCase().split(/[\s,;]+/).filter(function (x) {
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x);
  });
}

function senderAddress_(from) {
  var m = String(from || '').match(/<([^<>\s]+@[^<>\s]+)>/);
  return (m ? m[1] : String(from || '').trim()).toLowerCase();
}

/** True only for an allowed address whose email did not fail Gmail's own sender check (DMARC). */
function senderAllowed_(msg, allowed) {
  if (allowed.indexOf(senderAddress_(msg.getFrom())) < 0) { return false; }
  try {
    var raw = String(msg.getRawContent() || '');
    var head = raw.split(/\r?\n\r?\n/)[0];
    var lines = head.match(/^Authentication-Results:.*(?:\r?\n[ \t].*)*/gim) || [];
    for (var i = 0; i < lines.length; i++) { if (/\bdmarc=fail\b/i.test(lines[i])) { return false; } }
  } catch (e) { /* no raw header available: the address check stands */ }
  return true;
}

/** One email becomes one saved article. Returns the new index entry, or null if it was skipped. */
function saveMessage_(msg, items) {
  var html = msg.getBody() || '';
  var plain = msg.getPlainBody() || '';
  var link = singleLinkFrom_(plain);
  if (link) {
    var r = saveUrl_(link, items, cleanSubject_(msg.getSubject()), null);
    return r.item || null;
  }
  var hasHtml = /<(p|div|table|br|a|img|span|h[1-6])\b/i.test(html);
  var fwd = extractForwardedPlain_(plain);
  var from = msg.getFrom() || '';
  var title = cleanSubject_(fwd.subject || msg.getSubject());
  var author = fwd.author || nameFromAddress_(from);
  var date = fwd.date || msg.getDate();
  var cleaned = hasHtml ? cleanHtml_(stripForwardedHeader_(bodyOf_(html))) : textToHtml_(fwd.body || plain);
  var isSubstack = /@(\w+\.)?substack\.com/i.test(from) || /substack\.com\/(redirect|app-link)/i.test(html);
  var source = hasHtml ? findViewInBrowserLink_(html) : '';
  return storeArticle_(items, {
    title: title, author: author, date: date, type: isSubstack ? 'substack' : 'email',
    source: source, html: cleaned, cover: ''
  });
}

/** Saves a link as an article. Returns { item } or { error } or { existing }. */
function saveUrl_(url, items, fallbackTitle, fallbackDate) {
  url = String(url || '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url)) { return { error: 'badurl' }; }
  var clean = cleanSourceUrl_(url);
  for (var i = 0; i < items.length; i++) {
    if (items[i].source && (items[i].source === clean || items[i].source === url)) { return { existing: items[i] }; }
  }
  SUBSTACK_NOTE = '';
  var post = fetchSubstackPost_(url);
  if (post) {
    var authors = substackAuthor_(post, url);
    var body = post.body_html;
    if (post.audience && post.audience !== 'everyone') {
      body = '<blockquote><p>Preview only: this post is for paid subscribers. Forward the newsletter email itself to save the full text.</p></blockquote>' + body;
    }
    var itemS = storeArticle_(items, {
      title: post.title, author: authors, date: post.post_date ? new Date(post.post_date) : (fallbackDate || new Date()),
      desc: String(post.subtitle || post.description || ''),
      type: 'substack', source: post.canonical_url || clean, html: cleanHtml_(body), cover: String(post.cover_image || '')
    });
    return { item: itemS };
  }
  var page = null;
  try { page = fetchWebPage_(url); } catch (e) { page = null; }
  if (page && plainText_(page.bodyHtml).length >= 300) {
    var itemW = storeArticle_(items, {
      title: page.title || fallbackTitle || hostOf_(url), author: page.author || hostOf_(url),
      date: page.date || fallbackDate || new Date(), type: (page.author || page.date) ? 'blog' : 'web',
      source: cleanSourceUrl_(page.canonical || url), html: cleanHtml_(page.bodyHtml), cover: page.cover || ''
    });
    return { item: itemW };
  }
  // Not readable here: keep the link so it is not lost
  var t = fallbackTitle && !/^https?:/i.test(fallbackTitle) ? fallbackTitle : hostOf_(url);
  var itemL = storeArticle_(items, {
    title: t, author: hostOf_(url), date: fallbackDate || new Date(), type: 'web', source: clean,
    html: '<p>This page could not be read automatically (it may need a login, load its text with JavaScript, or block readers).' + (SUBSTACK_NOTE ? ' ' + esc_(SUBSTACK_NOTE) : '') + '</p><p><a href="' +
      esc_(clean) + '">Open the original page</a></p>',
    cover: ''
  });
  return { item: itemL };
}

/** Embeds the pictures, writes the article file, and returns the index entry (the caller adds it to the index). */
function storeArticle_(items, a) {
  var emb = embedImages_(a.html);
  var id = newId_(items);
  var desc = String(a.desc || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  var head = '<h1>' + esc_(a.title) + '</h1>' + (desc ? '<p class="dek">' + esc_(desc) + '</p>' : '') +
    '<p class="by">' + esc_(a.author || '') + '</p>';
  var full = head + emb.html;
  sub_('articles').createFile(id + '.html', full, 'text/html');
  var cover = /^https:\/\//i.test(a.cover || '') ? a.cover : (emb.cover || '');
  var date = a.date instanceof Date && !isNaN(a.date.getTime()) ? a.date : new Date();
  return {
    id: id,
    author: String(a.author || '').slice(0, 120),
    type: a.type,
    title: String(a.title || 'Untitled').slice(0, 300),
    prev: decodeEntities_(plainText_(emb.html)).slice(0, 160),
    date: Utilities.formatDate(date, 'UTC', 'yyyy-MM-dd'),
    status: 'unread', statusAt: 0, img: false,
    cover: cover, source: String(a.source || '')
  };
}

function newId_(items) {
  var used = {};
  items.forEach(function (it) { used[it.id] = true; });
  var id;
  do {
    id = 'b' + Utilities.getUuid().replace(/-/g, '').slice(0, 11);
  } while (used[id]);
  return id;
}

/* ---------- cleaning ---------- */

function bodyOf_(html) {
  var m = String(html).match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
  return m ? m[1] : String(html);
}

/** Turns messy email or page HTML into plain, readable HTML: no styles, no scripts, tables become blocks. */
function cleanHtml_(html) {
  var h = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg|iframe|object|embed|form|button|select|textarea|head|title|meta|link|base)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(meta|link|base|input)\b[^>]*>/gi, '')
    .replace(/<(div|span|p|td|tr|table)\b[^>]*(?:display\s*:\s*none|visibility\s*:\s*hidden|max-height\s*:\s*0)[^>]*>[\s\S]*?<\/\1>/gi, '');
  h = normalizeImages_(h);
  h = h.replace(/<img\b[^>]*>/gi, function (tag) {
    var w = parseInt(getAttr_(tag, 'width'), 10), g = parseInt(getAttr_(tag, 'height'), 10);
    return ((!isNaN(w) && w <= 3) || (!isNaN(g) && g <= 3)) ? '' : tag;
  });
  h = h.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, function (all, slash, name, attrs) {
    var n = name.toLowerCase();
    if (TABLE_TAGS[n]) { return slash ? '</div>' : '<div>'; }
    if (!ALLOWED_TAGS[n]) { return ''; }
    if (slash) { return '</' + n + '>'; }
    if (n === 'a') {
      var href = decodeEntities_(getAttr_(attrs, 'href') || '').trim();
      return /^https?:\/\//i.test(href) ? '<a href="' + esc_(href) + '">' : '<a>';
    }
    if (n === 'img') {
      var src = decodeEntities_(getAttr_(attrs, 'src') || '').trim();
      if (!/^https?:\/\//i.test(src)) { return ''; }
      return '<img src="' + esc_(src) + '" alt="' + esc_(decodeEntities_(getAttr_(attrs, 'alt') || '')) + '">';
    }
    return '<' + n + '>';
  });
  for (var k = 0; k < 4; k++) {
    h = h.replace(/<(div|span|p|b|strong|em|i|u|s)>\s*<\/\1>/gi, '');
  }
  h = h.replace(/(\s*<br\s*\/?>\s*){3,}/gi, '<br><br>').replace(/\n{3,}/g, '\n\n').trim();
  return h;
}

function textToHtml_(text) {
  return String(text || '').trim().split(/\n{2,}/).map(function (p) {
    return '<p>' + esc_(p).replace(/\n/g, '<br>') + '</p>';
  }).join('');
}

/** Reads the forwarded header (From, Date, Subject) out of the plain text of a hand-forwarded email. */
function extractForwardedPlain_(plain) {
  var re = /^[ \t>]*-{3,}\s*Forwarded message\s*-{3,}[ \t]*\r?\n((?:[ \t>]*(?:From|Date|Subject|To|Cc|Reply-To|Sent)\s*:.*(?:\r?\n|$))+)/im;
  var m = String(plain).match(re);
  if (!m) { return { body: plain, author: '', date: null, subject: '' }; }
  var lines = m[1].split(/\r?\n/);
  function field(label) {
    for (var i = 0; i < lines.length; i++) {
      var lm = lines[i].replace(/^[ \t>]+/, '').match(new RegExp('^' + label + '\\s*:\\s*(.*)$', 'i'));
      if (lm) { return lm[1].trim(); }
    }
    return '';
  }
  var dateRaw = field('Date') || field('Sent');
  var date = null;
  if (dateRaw) {
    var d = new Date(dateRaw.replace(/\s+at\s+/i, ' '));
    if (!isNaN(d.getTime())) { date = d; }
  }
  return {
    body: (plain.slice(0, m.index) + plain.slice(m.index + m[0].length)).trim(),
    author: nameFromAddress_(field('From')), date: date, subject: field('Subject')
  };
}

/** Removes the "Forwarded message" header block from the HTML of a hand-forwarded email. */
function stripForwardedHeader_(html) {
  var m = /-{3,}\s*Forwarded message\s*-{3,}/i.exec(html);
  if (!m) { return html; }
  var pos = m.index + m[0].length;
  var label = /(?:From|Date|Subject|To|Cc|Reply-To|Sent)\s*:/gi;
  for (var guard = 0; guard < 8; guard++) {
    label.lastIndex = pos;
    var f = label.exec(html);
    if (!f || f.index - pos > 500) { break; }
    pos = f.index + f[0].length;
  }
  var after = /<br\s*\/?>|<\/div>|<\/p>/i.exec(html.slice(pos));
  var end = after ? pos + after.index + after[0].length : pos;
  var startTag = html.lastIndexOf('<', m.index);
  var cutFrom = startTag >= 0 && m.index - startTag < 200 ? startTag : m.index;
  return html.slice(0, cutFrom) + html.slice(end);
}

/* ---------- pictures ---------- */

/** Downloads the pictures and puts them inside the article, so it still looks right later, offline. */
function embedImages_(html) {
  var srcs = [];
  html.replace(/<img\b[^>]*\ssrc="([^"]+)"/gi, function (m, s) {
    var u = decodeEntities_(s);
    if (/^https?:/i.test(u) && srcs.indexOf(u) < 0) { srcs.push(u); }
    return m;
  });
  var todo = srcs.slice(0, INTAKE.MAX_IMAGES);
  var reqs = todo.map(function (u) {
    return { url: u, muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'Mozilla/5.0' } };
  });
  var results = [];
  try { results = reqs.length ? UrlFetchApp.fetchAll(reqs) : []; } catch (e) { results = []; }
  var replace = {};
  var drop = {};
  var seenHash = {};
  var total = 0;
  var cover = '';
  results.forEach(function (res, i) {
    var u = todo[i];
    try {
      if (res.getResponseCode() !== 200) { return; }
      var blob = res.getBlob();
      var ct = String(blob.getContentType() || '').toLowerCase().split(';')[0];
      if (!/^image\/(png|jpeg|jpg|gif|webp)$/.test(ct)) { return; }
      var bytes = blob.getBytes();
      if (bytes.length < INTAKE.MIN_IMAGE_BYTES) { drop[u] = true; return; }
      var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes));
      if (seenHash[hash]) { drop[u] = true; return; }
      seenHash[hash] = true;
      if (!cover && bytes.length >= INTAKE.COVER_MIN_BYTES && /^https:/i.test(u)) { cover = u; }
      if (bytes.length > INTAKE.MAX_IMAGE_BYTES || total + bytes.length > INTAKE.MAX_TOTAL_BYTES) { return; }
      total += bytes.length;
      replace[u] = 'data:' + ct + ';base64,' + Utilities.base64Encode(bytes);
    } catch (e) { /* keep the original link */ }
  });
  var out = html.replace(/<img\b[^>]*>/gi, function (tag) {
    var u = decodeEntities_(getAttr_(tag, 'src') || '');
    if (drop[u]) { return ''; }
    if (replace[u]) { return tag.replace(/\ssrc="[^"]*"/i, ' src="' + replace[u] + '"'); }
    return tag;
  });
  return { html: out, cover: cover };
}

/* ---------- small helpers ---------- */

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function hostOf_(url) {
  return String(url).replace(/^https?:\/\//i, '').split(/[\/?#]/)[0].replace(/^www\./i, '');
}

/* ---------- reading pages (saving a page from its link) ---------- */

var PAGE_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
var MIN_ARTICLE_CHARS = 500;
var CONTENT_RE = /(^|[\s_-])(post|entry|article|story|blog|page)[-_]?(content|body|text)([\s_-]|$)|gh-content|prose|markdown-body|rich-text|e-content|single-content/i;
var NOISE_RE = /(^|[\s_-])(share|sharing|social|related|comments?|newsletter|subscribe|subscription|signup|sidebar|cookie|advert|ads?|promo|breadcrumbs?|pagination|toc|recommended|popup|modal)([\s_-]|$)/i;

/** Reads a Substack post (public or preview) from the link. Returns null if it is not a Substack post. */
/** Author of a Substack post: the byline, else the author named on the page, else the publication, else the site name. Never empty. */
function substackAuthor_(post, url) {
  var names = (post.publishedBylines || []).map(function (b) { return b && b.name; }).filter(String).join(', ');
  if (names) { return names; }
  try {
    var page = fetchWebPage_(post.canonical_url || url);
    if (page && page.author) { return page.author; }
  } catch (e) { /* fall through */ }
  var pub = post.publication && post.publication.name;
  if (pub) { return String(pub); }
  return hostOf_(post.canonical_url || url);
}

/** Fills in the author on saved items that have none (up to 4 per call). Returns how many were fixed. */
function repairAuthors_() {
  var folder = root_();
  var items = readJson_(folder, 'index.json', []);
  var fixed = 0;
  for (var i = 0; i < items.length && fixed < 4; i++) {
    var it = items[i];
    if (it.author || !it.source) { continue; }
    var author = '';
    try {
      var post = fetchSubstackPost_(it.source);
      author = post ? substackAuthor_(post, it.source) : '';
      if (!author) {
        var page = fetchWebPage_(it.source);
        author = (page && page.author) || '';
      }
    } catch (e) { author = ''; }
    if (!author) { author = hostOf_(it.source); }
    if (!author) { continue; }
    it.author = String(author).slice(0, 120);
    var f = sub_('articles').getFilesByName(it.id + '.html');
    if (f.hasNext()) {
      var file = f.next();
      var html = file.getBlob().getDataAsString();
      var upd = html.replace('<p class="by"></p>', '<p class="by">' + esc_(it.author) + '</p>');
      if (upd !== html) { file.setContent(upd); }
    }
    fixed++;
  }
  if (fixed) { writeJson_(folder, 'index.json', items); }
  return fixed;
}

var SUBSTACK_NOTE = '';
function fetchSubstackPost_(url) {
  let u = url;
  if (!/\/p\/[^\/?#]+/.test(u)) u = resolveRedirects_(u);

  const m = u.match(/^https?:\/\/([^\/?#]+)(\/[^?#]*)?/i);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const path = m[2] || '';

  let origin = '';
  let slug = '';
  let mm = path.match(/^\/pub\/([^\/]+)\/p\/([^\/]+)/);
  if (host === 'open.substack.com' && mm) {
    origin = 'https://' + mm[1] + '.substack.com';
    slug = mm[2];
  } else {
    mm = path.match(/^\/p\/([^\/]+)/);
    if (mm) { origin = 'https://' + host; slug = mm[1]; }
  }
  if (!slug) return null;

  SUBSTACK_NOTE = '';
  const opts = {
    muteHttpExceptions: true, followRedirects: true,
    headers: { 'User-Agent': PAGE_UA, 'Accept': 'application/json,text/plain,*/*', 'Accept-Language': 'en-US,en;q=0.9', 'Referer': origin + '/p/' + slug }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = UrlFetchApp.fetch(origin + '/api/v1/posts/' + slug, opts);
      const code = res.getResponseCode();
      if (code === 200) {
        const post = JSON.parse(res.getContentText());
        if (post && post.body_html && post.title) { return post; }
        SUBSTACK_NOTE = 'Substack sent no text for this post.';
        return null;
      }
      SUBSTACK_NOTE = 'Substack answered with HTTP ' + code + '.';
      if (code !== 429 && code < 500) { return null; }
    } catch (e) {
      SUBSTACK_NOTE = 'The request to Substack failed (' + String(e.message || e).slice(0, 80) + ').';
    }
    if (attempt === 0) { Utilities.sleep(1200); }
  }
  return null;
}

/** Follows redirects by hand (up to 5) and returns the last address. */
function resolveRedirects_(url) {
  let current = url;
  for (let i = 0; i < 5; i++) {
    let res;
    try {
      res = UrlFetchApp.fetch(current, { muteHttpExceptions: true, followRedirects: false });
    } catch (e) {
      return current;
    }
    const code = res.getResponseCode();
    const headers = res.getHeaders();
    const loc = headers['Location'] || headers['location'];
    if (code >= 300 && code < 400 && loc) {
      current = /^https?:/i.test(loc) ? loc : current.replace(/^(https?:\/\/[^\/]+).*$/i, '$1') + loc;
    } else {
      return current;
    }
  }
  return current;
}

/** Reads an ordinary web page. Returns null when there is no readable article (a page that loads its text
 *  with JavaScript, a login or paywall page, or a site that blocks automatic readers). */
function fetchWebPage_(url) {
  let res;
  try {
    res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': PAGE_UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
    });
  } catch (e) {
    return null;
  }
  if (res.getResponseCode() !== 200) return null;
  const headers = res.getHeaders();
  const type = String(headers['Content-Type'] || headers['content-type'] || '').toLowerCase();
  if (type && type.indexOf('html') < 0) return null;
  return pageFromHtml_(res.getContentText(), url);
}

/** Turns the HTML of a page into { title, author, date, canonical, bodyHtml }, or null if there is no article. */
function pageFromHtml_(html, url) {
  const main = extractMainHtml_(html);
  if (!main) return null;
  const meta = readMeta_(html);
  const canonical = /^https?:/i.test(meta.canonical || '') ? meta.canonical : '';
  const base = canonical || url;
  const bodyHtml = absolutizeUrls_(normalizeImages_(main), base);

  let title = meta['og:title'] || meta['twitter:title'] || meta.__ldTitle || '';
  if (!title && meta.__title) {
    title = meta.__title;
    const site = meta['og:site_name'] || '';
    if (site && title.toLowerCase().slice(-site.length) === site.toLowerCase()) {
      title = title.slice(0, title.length - site.length).replace(/[\s|\u2013\u2014-]+$/, '');
    }
  }

  let author = meta.author || meta.__ldAuthor || '';
  if (!author && /written|author|by/i.test(meta['twitter:label1'] || '')) author = meta['twitter:data1'] || '';
  if (!author && meta['article:author'] && !/^https?:/i.test(meta['article:author'])) author = meta['article:author'];

  let date = null;
  const rawDate = meta['article:published_time'] || meta.__ldDate || meta.date || '';
  if (rawDate) {
    const d = new Date(rawDate);
    if (!isNaN(d.getTime())) date = d;
  }
  var cover = meta['og:image'] || meta['twitter:image'] || '';
  if (cover) { cover = absolutizeUrls_('<img src="' + cover.replace(/"/g, '%22') + '">', base).replace(/^<img src="|">$/g, ''); }
  return { title: title.trim(), author: String(author).trim(), date: date, canonical: canonical, bodyHtml: bodyHtml, cover: /^https:/i.test(cover) ? cover : '' };
}

/** Reads the meta tags, the canonical link, the page title and the JSON-LD data from the head. */
function readMeta_(html) {
  const end = html.search(/<\/head>/i);
  const head = html.slice(0, end > 0 ? end : 200000);
  const meta = {};
  (head.match(/<meta\b[^>]*>/gi) || []).forEach(function (tag) {
    const key = (getAttr_(tag, 'property') || getAttr_(tag, 'name') || '').toLowerCase();
    const val = getAttr_(tag, 'content');
    if (key && val && !meta.hasOwnProperty(key)) meta[key] = decodeEntities_(val).trim();
  });
  const lk = head.match(/<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/i);
  if (lk) meta.canonical = decodeEntities_(getAttr_(lk[0], 'href'));
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (t) meta.__title = decodeEntities_(t[1]).replace(/\s+/g, ' ').trim();

  const ld = {};
  (head.match(/<script\b[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) || []).forEach(function (s) {
    try {
      findLd_(JSON.parse(s.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '')), ld, 0);
    } catch (e) { /* ignore bad JSON */ }
  });
  if (ld.author) meta.__ldAuthor = ld.author;
  if (ld.date) meta.__ldDate = ld.date;
  if (ld.headline) meta.__ldTitle = ld.headline;
  return meta;
}

function findLd_(node, out, depth) {
  if (!node || depth > 5) return;
  if (Array.isArray(node)) { node.forEach(function (n) { findLd_(n, out, depth + 1); }); return; }
  if (typeof node !== 'object') return;
  if (node.author && !out.author) {
    const list = Array.isArray(node.author) ? node.author : [node.author];
    const names = list.map(function (a) { return typeof a === 'string' ? a : (a && a.name) || ''; }).filter(String);
    if (names.length) out.author = names.join(', ');
  }
  if (node.datePublished && !out.date) out.date = String(node.datePublished);
  if (node.headline && !out.headline) out.headline = String(node.headline);
  Object.keys(node).forEach(function (k) {
    if (k === '@graph' || (node[k] && typeof node[k] === 'object')) findLd_(node[k], out, depth + 1);
  });
}

/** Finds the article text in a page. Returns its HTML, or '' when there is not enough text. */
function extractMainHtml_(html) {
  let h = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const bi = h.search(/<body\b/i);
  if (bi >= 0) h = h.slice(bi);
  h = h.replace(/<(script|style|noscript|template|svg|iframe|form|nav|aside|footer|header|button|select|dialog)\b[\s\S]*?<\/\1>/gi, '');
  h = removeNoiseBlocks_(h);

  // Three tiers, tried in order: blocks named like article content, then <article> or <main>, then the whole page
  const tiers = [[], [], [h]];
  const re = /<(article|main|div|section)\b([^>]*)>/gi;
  let m;
  let count = 0;
  while ((m = re.exec(h)) && count < 300) {
    const tag = m[1].toLowerCase();
    const label = getAttr_(m[2], 'class') + ' ' + getAttr_(m[2], 'id');
    const tier = CONTENT_RE.test(label) ? 0 : (tag === 'article' || tag === 'main') ? 1 : -1;
    if (tier < 0) continue;
    const el = balancedElement_(h, m.index, tag);
    if (el) { tiers[tier].push(el); count++; }
  }

  for (let t = 0; t < tiers.length; t++) {
    const scored = tiers[t].map(function (el) {
      const sc = scoreHtml_(el);
      return { html: el, text: sc.text, value: sc.text - 2 * sc.link };
    }).filter(function (c) { return c.text >= MIN_ARTICLE_CHARS && c.value > 0; });
    if (!scored.length) continue;
    let best = 0;
    scored.forEach(function (c) { if (c.value > best) best = c.value; });
    let pick = null;
    scored.forEach(function (c) {
      if (c.value >= best * 0.9 && (!pick || c.html.length < pick.html.length)) pick = c;
    });
    return pick.html.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>/i, '');
  }
  return '';
}

/** Counts the text inside paragraphs (and how much of it is link text). */
function scoreHtml_(h) {
  let text = 0;
  let link = 0;
  h.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, function (m, inner) {
    const t = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (t.length < 40) return m;
    text += t.length;
    (inner.match(/<a\b[\s\S]*?<\/a>/gi) || []).forEach(function (a) {
      link += a.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().length;
    });
    return m;
  });
  return { text: text, link: link };
}

function plainText_(h) {
  return String(h).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Removes small blocks named like share buttons, related posts, newsletter sign-ups and ads. */
function removeNoiseBlocks_(h) {
  const re = /<(div|section|ul)\b([^>]*)>/gi;
  let out = '';
  let last = 0;
  let guard = 0;
  let m;
  while ((m = re.exec(h)) && guard++ < 600) {
    if (m.index < last) continue;
    const label = getAttr_(m[2], 'class') + ' ' + getAttr_(m[2], 'id');
    if (!NOISE_RE.test(label)) continue;
    const el = balancedElement_(h, m.index, m[1].toLowerCase());
    if (!el || plainText_(el).length > 1200) continue;
    out += h.slice(last, m.index);
    last = m.index + el.length;
    re.lastIndex = last;
  }
  return out + h.slice(last);
}

/** Returns the element that starts at position start, including everything inside it. */
function balancedElement_(html, start, tag) {
  const re = new RegExp('<(/?)' + tag + '\\b[^>]*>', 'gi');
  re.lastIndex = start;
  let depth = 0;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) {
      depth--;
      if (depth === 0) return html.slice(start, re.lastIndex);
    } else if (!/\/\s*>$/.test(m[0])) {
      depth++;
    }
  }
  return null;
}

/** Gives every picture a plain src: uses the lazy-loading address when the normal one is empty. */
function normalizeImages_(html) {
  return html.replace(/<img\b[^>]*>/gi, function (tag) {
    let src = getAttr_(tag, 'src');
    if (!src || /^data:/i.test(src)) {
      src = getAttr_(tag, 'data-src') || getAttr_(tag, 'data-lazy-src') || getAttr_(tag, 'data-original') || '';
    }
    if (!src) {
      const ss = getAttr_(tag, 'srcset') || getAttr_(tag, 'data-srcset');
      if (ss) {
        const parts = ss.split(',').map(function (x) { return x.trim().split(/\s+/)[0]; }).filter(String);
        src = parts[parts.length - 1] || '';
      }
    }
    if (!src || /^data:/i.test(src)) return '';
    const w = getAttr_(tag, 'width');
    const hg = getAttr_(tag, 'height');
    return '<img src="' + src.replace(/"/g, '%22') + '" alt="' + (getAttr_(tag, 'alt') || '').replace(/"/g, '&quot;') + '"' +
      (w ? ' width="' + w + '"' : '') + (hg ? ' height="' + hg + '"' : '') + '>';
  });
}

/** Turns relative links and picture addresses into full addresses. */
function absolutizeUrls_(html, base) {
  const m = String(base).match(/^(https?:)\/\/([^\/?#]+)(\/[^?#]*)?/i);
  if (!m) return html;
  const origin = m[1] + '//' + m[2];
  const dir = origin + (m[3] || '/').replace(/[^\/]*$/, '');
  const fix = function (u) {
    u = decodeEntities_(u).trim();
    if (/^(https?:|data:|mailto:|tel:|#|javascript:)/i.test(u)) return u;
    if (/^\/\//.test(u)) return m[1] + u;
    if (u.charAt(0) === '/') return origin + u;
    return dir + u;
  };
  return html.replace(/(\s(?:href|src)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, function (all, pre, a, b) {
    return pre + '"' + fix(a !== undefined ? a : b).replace(/"/g, '%22') + '"';
  });
}

/** Removes tracking parts from an address (newsletter subscriber ids, utm_ tags and similar). */
function cleanSourceUrl_(url) {
  const m = String(url).match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (!m || !m[2]) return String(url);
  const kept = m[2].slice(1).split('&').filter(function (p) {
    return p && !/^(utm_[^=]*|ck_subscriber_id|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|igshid|si|ref_src|s_cid)(=|$)/i.test(p);
  });
  return m[1] + (kept.length ? '?' + kept.join('&') : '') + (m[3] || '');
}

function getAttr_(tagOrAttrs, name) {
  const re = new RegExp('(?:^|[\\s])' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
  const m = String(tagOrAttrs).match(re);
  return m ? (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]) : '';
}

function decodeEntities_(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '\u2019', lsquo: '\u2018',
                  rdquo: '\u201d', ldquo: '\u201c', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013',
                  zwnj: '', zwj: '', shy: '', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', middot: '\u00b7' };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return safeFromCodePoint_(parseInt(n, 16)); })
    .replace(/&#(\d+);/g, function (m, n) { return safeFromCodePoint_(parseInt(n, 10)); })
    .replace(/&([a-z]+);/gi, function (m, n) { return named.hasOwnProperty(n.toLowerCase()) ? named[n.toLowerCase()] : m; });
}

function safeFromCodePoint_(n) {
  try { return String.fromCodePoint(n); } catch (e) { return ''; }
}

/** Returns the link if the email is just one link with a few words around it, otherwise ''. */
function singleLinkFrom_(plain) {
  const text = String(plain || '').trim();
  const urls = (text.match(/https?:\/\/[^\s<>"')\]]+/g) || []).filter(function (u, i, a) { return a.indexOf(u) === i; });
  if (urls.length !== 1) return '';
  const rest = text.replace(urls[0], '').replace(/\s+/g, ' ').trim();
  return rest.length <= 200 ? urls[0] : '';
}

function nameFromAddress_(from) {
  const s = String(from || '').trim();
  const m = s.match(/^"?([^"<]*?)"?\s*<([^>]*)>/);
  const name = m ? m[1].trim() : '';
  if (name) return name;
  return (m ? m[2] : s).replace(/[<>]/g, '').trim();
}

function findViewInBrowserLink_(html) {
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (/view (this )?(email |message )?(in|on|online|in your) ?(your |a )?(web )?browser|view online|read online|read in browser|open in browser|view this email|read on the web|view as a web ?page/i.test(text)) {
      const href = decodeEntities_(getAttr_(m[1], 'href') || '');
      if (/^https?:/i.test(href)) return href;
    }
  }
  return '';
}

function cleanSubject_(subject) {
  let s = String(subject || '').trim();
  while (/^(fwd?|fw|re)\s*:\s*/i.test(s)) s = s.replace(/^(fwd?|fw|re)\s*:\s*/i, '');
  return s || 'Untitled email';
}



/* ---------- nightly backup: one copy, overwritten each night ---------- */

var BACKUP = { FOLDER: 'Bookmark backup', HOUR: 3, MAX_MS: 270000 };

/** Run once by hand: sets up the nightly backup (about 3 am) and makes the first copy now. */
function installDailyBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupNow') { ScriptApp.deleteTrigger(t); }
  });
  ScriptApp.newTrigger('backupNow').timeBased().everyDays(1).atHour(BACKUP.HOUR).create();
  console.log('Nightly backup is on. Now deploy a new version (Deploy > Manage deployments > pencil > New version).');
  return backupNow();
}

/** Keeps one mirror of your library in the Drive folder "Bookmark backup". Safe to run any time. */
function backupNow() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return backupRun_(); } finally { lock.releaseLock(); }
}

function backupFolder_() {
  var it = DriveApp.getFoldersByName(BACKUP.FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP.FOLDER);
}

function backupRun_() {
  var started = Date.now();
  var src = root_();
  var dest = backupFolder_();
  var copied = 0, removed = 0, partial = false;
  ['index.json', 'seen.json'].forEach(function (name) {
    var f = src.getFilesByName(name);
    if (f.hasNext()) { writeJson_(dest, name, JSON.parse(f.next().getBlob().getDataAsString())); copied++; }
  });
  ['articles', 'state'].forEach(function (sub) {
    var sf = src.getFoldersByName(sub);
    if (!sf.hasNext() || partial) { return; }
    var from = sf.next();
    var df = dest.getFoldersByName(sub);
    var to = df.hasNext() ? df.next() : dest.createFolder(sub);
    var have = {};
    var it = to.getFiles();
    while (it.hasNext()) { var d0 = it.next(); have[d0.getName()] = d0; }
    var live = {};
    it = from.getFiles();
    while (it.hasNext()) {
      if (Date.now() - started > BACKUP.MAX_MS) { partial = true; break; }
      var f = it.next();
      var name = f.getName();
      live[name] = true;
      var d = have[name];
      if (!d) { f.makeCopy(name, to); copied++; }
      else if (f.getLastUpdated().getTime() > d.getLastUpdated().getTime()) { d.setContent(f.getBlob().getDataAsString()); copied++; }
    }
    if (!partial) {
      Object.keys(have).forEach(function (n) { if (!live[n]) { have[n].setTrashed(true); removed++; } });
    }
  });
  var info = { at: new Date().toISOString(), copied: copied, removed: removed, partial: partial };
  writeJson_(dest, 'backup-info.json', info);
  console.log('Backup done: ' + JSON.stringify(info));
  return info;
}
