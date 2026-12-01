# Desktop pet and pet packs

A small companion on your desktop that shows, across every project and machine you have connected, whether a thread needs you. Available in the desktop app on macOS and Windows. It is a beta, off until you turn it on.

## Turn it on

Turn on **Settings → Labs → Desktop pet**. Until then the pet has no settings page, menu items or command palette entries, and its keyboard shortcuts do nothing. Once it is on, **Settings → Desktop pet** holds its settings, and it appears in the command palette ("Pet: Show or hide the desktop pet") and in the tray and Window menus. No shortcut is bound; add one in Settings → Keybindings if you want it. Turning it off, from either settings page or the pet's right-click menu, hides all of these again.

The pet shows the most urgent thing first:

| It looks…               | When a thread…                                                     |
| ----------------------- | ------------------------------------------------------------------ |
| Alert, with a red badge | waits for an approval, an answer, or a guest, or hit a usage limit |
| Upset                   | failed and you have not opened it                                  |
| Happy                   | finished and you have not opened it                                |
| Busy                    | is working                                                         |
| Resting                 | nothing needs you                                                  |

The rules are the sidebar's own, so the pet never asks for help while the sidebar says all is well.

## Using it

- **Hover** to see the thread a click will open and how many others need you; the bubble keeps its size however big or small the pet is. **Click** to bring T3 Extend forward and jump to a thread that needs you, then click again for the next one, and so on round the list (clicking the bubble does the same). The order is the one in the table above, newest first; it starts again from the top when the thread you last opened is dealt with or something more urgent turns up. With nothing waiting on you, a click opens a working thread, or just brings the app forward when there is none. Turn this off in settings and a click only makes the pet wave.
- **Double-click** to make it wave. **Drag** to move it; near a screen edge it docks and peeks in. Pressing and holding for a moment, then letting go, does nothing, and dragging, double-clicking, right-clicking and hovering never bring the app forward.
- **Drag the handle** in the pet's bottom corner to resize it, from 40% to 200%. The handle appears when you rest the pointer on the pet, on the side with room to grow (the right, unless the pet is near or docked to the right edge of the screen); the pet grows and shrinks from its feet, or from the edge it is docked to, and the handle stays under the pointer. The same size is a slider in settings.
- **Right-click** for the menu: shrink to mini, hide, switch pet, settings, turn off.
- **Mini** is the whole pet in miniature, with a glow round its outline in the pet's status colour, and it blinks now and then, for as long as it is on screen; with reduced motion on, it stays still. It stays one size however big the pet is, and it never moves when you point at it: its bubble and thread list appear beside it, on the side with room. A click works as it does on the pet: it jumps to the next thread that needs you, and the bubble shows which one that is. For the whole list, click its badge or **All** in the bubble; choosing a thread brings the app forward. Double-click to bring the pet back. With clicks set not to open the app, a click opens the list instead.
- Drag the mini pet anywhere and it stays where you drop it. Drop it close to the left or right edge of the screen and it docks with half of it peeking out.
- It hides while an app is full screen (change this in settings), while the screen is locked, and holds still if your system asks for reduced motion. A pet whose state has not changed for about half a minute stops on a still frame, so it uses no CPU while nothing happens; pointing at it, a state change or a reaction starts it moving again.

Settings also has the size, walking along the bottom of the screen on its own, sounds, and a list of projects to watch (none ticked means all of them).

## Add a pet

**Settings → Desktop pet → Import a folder…** copies a pet pack into T3 Extend's own `pets` folder; the original is never changed. Imported packs show as **Imported** and can be removed there. It also accepts pets made for Codex (`pet.json` plus `spritesheet.webp`). T3 Extend never writes to Codex's folders.

## Make a pet pack

A pack is a folder:

```
my-pet/
  pet.json          required
  spritesheet.webp  required (PNG also works)
  orb.webp          optional: the mini form's animation, a strip of square cells
  sounds/*.mp3      optional (.ogg also works)
  preview.webp      optional: thumbnail for settings
  LICENSE           required
```

Only those file types are allowed. Anything else, including scripts, is refused. The pack, with everything in it, must be under 20 MB, and paths must stay inside the folder.

`pet.json`, with only the required fields:

```json
{
  "format": "t3pet/1",
  "id": "lion-guardian",
  "name": { "default": "Guardian Lion", "zh-CN": "守门小狮" },
  "license": { "assets": "CC-BY-4.0" },
  "atlas": { "image": "spritesheet.webp", "cell": [192, 208], "grid": [8, 12], "pixelArt": true }
}
```

| Field                      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | Lowercase letters, digits and dashes, 2 to 64 characters. Importing a pack with an existing id replaces it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `name`, `description`      | Text, or an object with `default` and any language, such as `zh-CN`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `author`, `version`        | Optional. `author` is `{ "name", "url" }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `license.assets`           | Required: the licence of the artwork.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `atlas.cell`, `atlas.grid` | Pixel size of one frame, and columns and rows. The sheet must be exactly `cell × grid`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `atlas.pixelArt`           | `true` draws without smoothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `states`                   | Optional. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `orb`                      | Optional: `{ "image", "cell", "frames", "durations" or "fps", "pixelArt" }`. The image is one row of `frames` square cells, each with the whole pet centred in it and a little room round it; the mini form draws a cell as it is, with no frame. It plays only this, whatever the pet is doing: it rests on the first cell and now and then plays the rest once, a blink. Without it the mini form shows one still frame cut from the idle row. A pack that lists `"states"` (one name per cell) instead of `frames` is still read, as that many frames. A problem in it (a cell that is not square, a missing or wrong-sized image) never refuses the pack: the pet works, its mini form shows the still frame, and importing says what was left out. |
| `reactions`                | Optional: `{ "click", "doubleClick" }` name the state to play. `click` plays when a click does not open the app (the setting is off); `doubleClick` plays on a double-click. Both default to `greet`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sounds`                   | Optional: state name to sound file. Played only if the user turns sounds on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `preview`                  | Optional thumbnail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### States

The app decides when each state plays. A pack only supplies the pictures. Rows of the sheet, in order, are the nine base states:

`idle`, `move-right`, `move-left`, `greet`, `jump`, `failed`, `waiting`, `working`, `review`.

Without a `states` entry a base state uses its row in that order, 8 frames at 8 fps, which is exactly a Codex sheet. To change one, or to add the optional `sleep`, `drag` and `peek` states in later rows, write an entry:

```json
"states": {
  "idle": { "row": 0, "frames": 6, "durations": [260, 200, 260, 120, 120, 320] },
  "working": { "row": 7, "frames": 6, "fps": 10, "loop": true },
  "sleep": { "row": 9, "frames": 4, "fps": 4, "loop": true }
}
```

`row` and `frames` must fit the grid. Give timing as `fps`, or as `durations` in milliseconds with one value per frame. `loop` defaults to on for resting states and off for one-off ones. A one-off state always returns to whatever the pet is doing at the time, so `next` is accepted but has no effect.

An optional state a pack leaves out plays a base state instead: `sleep` and `peek` play `idle`, `drag` plays `move-right`.

You can import a pack under any licence. The built-in pets, and any shared collection, only take licences that allow commercial use.
