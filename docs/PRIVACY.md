# Privacy Policy

Effective December 4, 2026.

OurSpace is a small, invite-only social network that is still being tested. This page says what
we collect, why, who else sees it, and how to get rid of it. We wrote it to match what the code
actually does, and the code is public, so you can check: [github.com/AltusRex/OurSpace](https://github.com/AltusRex/OurSpace).

## The short version

- We don't ask for your email, phone number, real name or birthday.
- We don't show ads, sell data, share it with advertisers, or use third-party analytics or trackers.
- Our own statistics are daily totals, never a record of what one person did.
- Deleting your account removes everything at once, right away.
- Most of what you post is seen by every member. Private messages are private from other members, but they aren't end-to-end encrypted.

## What we collect

**Your account.** A username, a display name, the date you joined, and who invited you. Your
password never reaches us: your browser turns it into a key first, and we store only a salted,
keyed hash of that key. If you set up an authenticator app for recovery, we store its secret
encrypted.

**What you make and post.** Your profile (layout, CSS, HTML, boxes, scripts, headline and
mood), photos and albums, saved boxes, comments, bulletins, private messages, friends and your Top 8, blocks, your
comment-approval setting, your autoplay setting, high scores you set in profile games (and the shared boards you joined), invites
you create (with any note you add), and feedback you send.

**Audio uploads.** Your audio library stores the recordings you choose, your track labels,
file sizes and upload dates. We remove common ID3 tags and do not retain the original filename.
Audio is served from the separate content origin at random addresses, like photos; anyone given
an audio address can open it. Only you can manage your library. Deleting a track or account removes
its stored audio, though copies others have already made may remain.

**Sign-in cookie.** One cookie that keeps you signed in for up to 30 days. It holds a random
value; we store only a hash of it. We use no other cookies, and profiles are shown in a
separate, cookieless frame.

**IP addresses.** We use your IP address to slow down password guessing. When a sign-in or
recovery attempt fails, the address is kept with a failure count so that repeated guessing gets
locked out. Entries more than a day old are deleted the next time anyone signs in. We don't log
IP addresses otherwise. Our host, Cloudflare, sees them as part of running the network (see
below).

**Statistics.** We count things per day, such as "how many profile views" or "how many comments
were blocked by the hustle filter", by page type and never by person. We also count, per day, which
web domains are linked, clicked and blocked. None of this is tied to your account.

**Editor diagnostics.** During the testbed we also count editor failures and workflow outcomes
such as loading, saving, imports and draft restoration. Reports contain a fixed event category,
error class, software build, numeric location in OurSpace's editor code, HTTP status or coarse
elapsed-time bucket. They do not include error messages, full stacks, profile contents, URLs,
account identifiers, device fingerprints or individual activity trails. These anonymous daily
groups are visible only to admins, limited in volume and pruned to seven UTC days whenever
reports are received or the diagnostics page is opened. They are not posted to GitHub.
Caught server exceptions are counted by error class and broad route category, never raw URLs.

## Photos and other media

Pictures, fonts and songs in a profile are loaded through OurSpace, so the sites they come from
never learn who viewed your profile.

**Photo uploads.** When you upload a photo, we strip its hidden metadata (camera details, the
GPS location, author and editing history, attached motion-photo videos and so on) before storing
it, keeping only what is needed to draw the picture and its colors. A JPEG keeps only its rotation, so it isn't sideways.
In its place we write an encrypted fingerprint that only OurSpace's servers can read. It names
the account that first uploaded that picture to OurSpace, and it stays in the file if someone
saves the photo and uploads it again, so admins can trace where a misused photo came from. Each
photo gets a different fingerprint, so nobody can match two photos to the same person by comparing
them. We also keep your albums, captions, photo comments and which photo is your profile picture.

Photos are shown only on members-only pages, at web addresses too random to guess. Anyone who
is given a photo's address can open it, like a private link on most sites. A deleted photo stops
working right away.

## Embedded players

Music and video boxes play from YouTube (privacy-enhanced mode), Vimeo, Spotify, SoundCloud,
Bandcamp, Mixcloud, Deezer, TikTok and the Internet Archive. When a player loads, your browser connects to that service, which sees your IP address
and follows its own privacy policy. Players load when you press play, or as soon as you open a
profile whose owner turned autoplay on. In the spirit of the old days, "Let profiles play music
and videos when I visit" is **on by default**. Turn it off in Settings and nothing loads until
you press play.

## Profile scripts

Profile scripts run in your browser in a locked-down sandbox. They can't make network requests,
read cookies, or learn who you are. If a profile has a high-score game, scores you set are saved
with your username and shown on that profile. Some games share a board between friends'
profiles. The first time you score on a shared board, OurSpace asks whether you want to join it.
If you do, your display name and best score are saved and shown on every profile that shows that
board. Nothing is saved if you don't join. Shared stores work the same way: what you add (a
vote, a mood, a word) shows on every profile that uses the store, without your name, and you can
leave and remove it under Settings. Shared counters only keep a total, nothing about who added.

## Who can see what

- **Other members** can see your profile, profile picture, photos and albums, display name, friends, Top 8, comments you leave, bulletins and high scores. OurSpace is invite-only, so people who aren't members can't see them, but any member can copy or screenshot what they see.
- **Private messages** are visible only to you and the person you're writing to in the app. They are stored on our servers without end-to-end encryption, like most social sites, so the people who run OurSpace could technically read them. We don't, unless we're legally required to or need to investigate a serious problem you or someone else reported.
- **Feedback** you send from the Feedback page is copied to a **public** issue on our GitHub repository so it can be worked on. Your username isn't included, but anything you write in it is public. The Feedback page says this too.
- **Admins** can see the member list, who invited whom, invites, and the daily statistics.

## Who we share data with

We never sell or rent your data, and we don't share it for advertising. The only other parties
involved are:

- **Cloudflare**, which hosts OurSpace (its servers, database and storage). It processes data for us under its own terms.
- **GitHub**, where feedback becomes public issues.
- **Embedded players** (see above), only when a player loads.
- **The law.** We'd disclose data if a valid legal process required it, and only what it required.

## Deleting your data

**Settings → Delete my account** removes your account and everything tied to it in one step:
your profile, photos (the files too), albums, comments (including ones on other people's
profiles and photos), messages (on both sides of
each conversation), bulletins, friends, blocks, scores, saved boxes, invites you created,
feedback, and your sign-in sessions. There's no waiting period, and it can't be undone.

A few things are outside that button:

- Feedback that was already posted to GitHub stays there. Ask an admin to remove it.
- Daily statistics are anonymous totals, so there's nothing to remove.
- Cloudflare keeps short-term database backups for disaster recovery, which roll off on their own within 30 days.
- Copies other members made themselves (screenshots, for example).

You can also delete single comments, bulletins and saved boxes at any time.

## Age

OurSpace is not for children under 13. If you're under the age at which your country lets you
agree to this on your own, you need a parent's or guardian's permission. If we learn that a
child under 13 has an account, we'll delete it.

## Security

Passwords are protected in your browser before they're sent, recovery secrets are encrypted,
and everything people write in profiles is compiled into safe code and shown in a sandbox. If
you find a security problem, please report it privately as explained in our
[security policy](https://github.com/AltusRex/OurSpace/security/policy).

## Changes and contact

If we change this policy, we'll update the date at the top and tell members on the site before
the change takes effect. Questions or requests: send a private message to an OurSpace admin, or
ask the person who invited you to pass it on.

The editor also counts mode switches, opening visual HTML, attempted/applied/blocked visual edits, component save/insert and element reorder events. These are finite event labels only, never source, element names, IDs, selectors or component names. Reusable HTML components are stored in browser-local storage, scoped to your account on this browser, not uploaded to the server.
