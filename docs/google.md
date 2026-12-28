# Google

Each account's Google contacts, calendars, events and Drive files, provided to the other apps of Ismou, read and changed at Google: the bridge keeps none of them. It has no page of its own: it is set up in the core's Settings, under Sources.

## Linking

- An account links one Google account from Settings. The action `connect` signs the browser in here (silently), then sends it to Google: authorization code with PKCE (`openid-client`), for `openid email contacts calendar drive`, offline. A link is good for ten minutes, in the browser that started it.
- Google comes back to `/api/google/callback`, which always ends on the core's page `/settings/sources/google`; a failure adds `?of=link-expired`, `link-refused` or `link-failed`, which only chooses a notice.
- The tokens are kept per account (`google_connections`), refreshed, and forgotten (revoked at Google) when the account removes Google or is deleted. Only `invalid_grant` ends a link by itself. Another refusal is a `502` and keeps it.
- What Google granted is kept with the link. A service it lacks offers "Allow access", which links again. The old link's tokens are never revoked: Google revokes a whole grant at once.

## Settings

- **The account's page** shows what is connected, with what Google holds (contacts, calendars, and the space used in Drive, since Google counts no files), a switch per service, and removal. While Google can't be reached, it says so and reads itself again every 30 seconds.
- **The administrator's page** holds the OAuth client (a "Web application" of the Google Cloud console, redirect URI `<PUBLIC_URL>/api/google/callback`). The secret never comes back: only its last characters. Another client ID, or removing the client, ends every link, and the form asks first ("Disconnect everyone").
- While no client is set, the account's page offers administrators "Set up Google": the core says who administers the platform in each call.

## Its secrets

The client's secret and the links' tokens are sealed in the database ([Credentials](https://github.com/ismou-workspace/sdk/blob/main/docs/conventions/credentials.md)) under the bridge's key: a file beside the database (`<DATABASE_PATH>.key`), unless `SECRET_KEY` gives it. Back it up with the database.

## Reaching Google

A token Google refuses is renewed once. A `429`, or a `403` for a rate limit, is asked again after 1 and 3 seconds, then answered `502`. A file going either way has 120 seconds, anything else 15. Behind a proxy, set `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`.

A service that is off, or not granted, is `active: false`: its lists are empty, through a share too, and everything else is a `409`, never a `404` (the core would drop the shares). The same holds without a link.

## Contacts

A Google person is a `contacts.contact` (its id the resource name without `people/`). Every field of the type has a place at Google, a birthday without a year included. A change writes only the parts of the person its fields lie in, so that the rest stays (other organizations, what other programs wrote). The favourite is Google's star, its owner's alone. Pictures stay at Google: each contact gets a drawn face. Google can't bring a deleted contact back, so there is no `trash`, and the tool that deletes asks first.

## Calendars and events

- A calendar of the account's list is a `calendar.calendar`, its colour the nearest of the six tints (the account's own at Google). One the account may only read is `writable: false`, and so are its events. Only a calendar's owner renames it, the main one can't be deleted, and one the account doesn't own is removed from its list.
- An event is a `calendar.event`, its id `<base64url(calendarId)>.<eventId>`. A list by range holds occurrences (Google expands series); a series read by its id gives its rule when the platform can say it, and its exceptions. A rule it can't say stays as it is when the event is changed.
- **Guests** are Google's to email: any write to an event that has some sends `sendUpdates=all`, and Artemis's tools ask first (`needs: "invite"`, `needs: "send"` to answer an invitation). A guest kept keeps their answer; rooms and the account itself are never listed.
- **Invitations in email** (`mail.invitation`, handled): Mail's card asks what Google's calendars of the account hold under the message's `UID` and shows that event. Accept, maybe and decline patch the account's own attendee there, so Google tells the organizer; nothing is filed or copied. A sender who isn't the organizer and a replaced or cancelled invitation can't be answered, nor one Google doesn't have.
- Occurrences are removed, changed and put back one by one. A removed event is cancelled at Google, and `restore` brings it back while Google has it. Google reminds by itself.
- Search takes words or people at any date, one occurrence per series.

## Files

- A file or folder of My Drive is a `drive.item`, its parent its folder, its `url` where Google Drive shows it. What Google shares with the account, and shared drives, don't show.
- Google's documents read as the file they export to (`.docx`, `.xlsx`, `.pptx`, `.png`); those that export to none have no `content` (`415`). None takes a new version (`409`).
- Lists take a folder, the trash, every file (by date, name or size, by family) or a search (names first, then the text of documents). A folder's contents and covers come from one query per 40 folders; more than 1,000 children leave them unknown. Sizes and versions of folders aren't told.
- `content` passes `Range` on. Google keeps no versions the bridge can give back, so `versions` is left out. Uploads are resumable; a name taken gets a number. Copies make at most 1,000 things.
- Through a share, nothing above the shared folder is reached, in operations and tools alike. `gather` and `place` move one item at a time: when one fails, those moved are put back.

## What isn't on this server

The bridge declares no usage, export or "empty all trash": what is at Google is Google's.

## Live updates

Writes through the core report themselves. A link made, removed or a service switched reports `id: null` for each type of the services concerned. Changes made at Google show on the next read.
