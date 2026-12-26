# Receiver add-ons

RoomCurve OS can show status boxes for separately installed audio receivers
without any receiver-specific code in RoomCurve itself. An add-on is an
external Ansible role/service (kept in its own repository) that:

1. publishes audio into the `roomcurve` PipeWire/Pulse sink like the built-in
   receivers, and
2. writes a small JSON file to `<roomcurve_data_dir>/receivers/<id>.json`
   (normally `/var/lib/roomcurve/receivers/<id>.json`) whenever its state
   changes.

The server only reads and displays these files. It does not start, stop or
configure the add-on.

The **Ricevitori aggiuntivi** / **Receiver add-ons** panel appears on
RoomCurve OS (`ROOMCURVE_OS=1`) when at least one JSON file is present. It
reloads automatically (SSE channel `receivers`, plus a periodic fallback) and
also serves the list through `/api/receivers-status`.

## File format

One file per add-on: `<id>.json` (letters, digits, `.`, `_`, `-`; up to 64 KB).
Unknown fields are ignored. Text fields can be a plain string or a localized
object with any of `it`, `en`, `de` (the UI picks the current language,
falling back to English/Italian).

```json
{
  "id": "example-receiver",
  "order": 100,
  "name": { "it": "Esempio", "en": "Example", "de": "Beispiel" },
  "description": { "it": "Ricevitore di esempio.", "en": "Example receiver." },
  "status": "ready",
  "statusText": { "it": "Pronto", "en": "Ready" },
  "pairing": {
    "label": { "it": "Codice", "en": "Code" },
    "code": "123 456 789 012",
    "hint": { "it": "Inserisci il codice nel telefono.", "en": "Enter the code on your phone." }
  },
  "senders": ["Phone"],
  "track": { "title": "Song", "artist": "Artist" },
  "error": null,
  "updated": 1790000000000
}
```

- `status`: `ready`, `playing`, `paused`, `loading`, `error`, `stopped` or
  `idle`. `statusText` is optional and overrides the generic translated label.
- `pairing` is optional. When `code` is present the panel shows a large
  monospaced code box with `label` and optional `hint`; this is what TV/phone
  pairing-code add-ons use. `code` can be omitted while waiting for a code.
- `senders` and `track` are optional status lines.
- `error` is shown as an error note.
- `order` sorts the boxes (lower first; default `100`).
- `updated` is an epoch-millisecond timestamp.

Files that are not valid JSON, too large or do not match the shape are
ignored. Only the fields above are returned by the API, with lengths capped.

## Add-on role checklist

- Create `{{ roomcurve_data_dir }}/receivers` owned by the `roomcurve` user
  (mode `0750`) and write `<id>.json` atomically (write a temporary file in the
  same directory, then rename it). Run the service as `roomcurve` so the file
  has the right owner.
- Use the `roomcurve` sink (`pulse/roomcurve`) for playback so RoomCurve's
  correction applies.
- Keep the add-on's role, service and documentation in its own repository;
  RoomCurve only needs this generic panel and the state-file directory.
- Remove the state file when the add-on is uninstalled (or let the panel hide
  when it is empty).
