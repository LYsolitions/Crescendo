PianoScribe for iPhone - hosting your own copy

When you host these files yourself, the app shows a "Record now" button that
records the song through the iPhone microphone.

The microphone works only on an https:// address. Two free ways to get one:

1) Netlify Drop (easiest)
   - On a computer, open https://app.netlify.com/drop
   - Drag this whole folder (the one holding index.html) onto the page.
   - You get an https:// link. Open it in Safari on the iPhone.

2) GitHub Pages
   - Make a new repository and upload all the files in this folder,
     keeping the js/ and vendor/ folders.
   - Settings > Pages > Deploy from branch > main / root.
   - Open the https://<your-name>.github.io/<repo>/ link in Safari.

On the iPhone:
   - In Safari, tap Share > Add to Home Screen.
   - The first time you tap "Record now", allow microphone access.
   - Play the song on another device or a speaker near the phone, tap Record now,
     then tap Stop when the song ends.
   - Saved files go to the Files app (Downloads).

Folder contents:
   index.html      the app
   js/             the app's code (analysis, arrangement, notation, audio)
   vendor/         note transcription (Basic Pitch), engraving (Verovio), PDF (jsPDF)
   demo.mp3        a made-up test song for the "Try the demo song" button
   icon.png, manifest.json   Home Screen icon and settings
