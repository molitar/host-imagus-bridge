HIB FFmpeg Companion  -  OPTIONAL
==================================

What it is
----------
A small helper program for the Host Imagus Bridge (HIB) add-on. Some videos can not be played by the browser or by HIB itself:
for example 4:2:2 / 4:4:4 / 12-bit HEVC (professional camera formats) or sound formats such as DTS and TrueHD.
With this helper switched on, HIB gives such a video to YOUR copy of FFmpeg, which converts it on the fly to ordinary H.264 + AAC.
HIB plays the result in its normal player (with seeking). The Download button still saves the ORIGINAL file.

It is OFF by default. If you never switch it on, HIB works exactly as it does without it: nothing runs and nothing is contacted.

What you need
-------------
* Windows, Firefox or Floorp with the HIB add-on (version 3.1.394 or newer recommended)
* Python 3.8 or newer   (python.org; tick "Add python.exe to PATH")
* FFmpeg: your own copy (for example the "full" build from gyan.dev). HIB does not contain or download FFmpeg.
  Unpack it anywhere; the folder that contains ffmpeg.exe and ffprobe.exe (often the "bin" folder) is what you point HIB at.

Setup (once)
------------
1. Keep this folder where it is (do not move it afterwards; if you do, run install_companion.bat again).
2. Double-click  install_companion.bat   (it registers hib_companion.py for YOUR Windows user only; nothing is installed system-wide).
3. In Firefox / Floorp open HIB > Tools > "FFmpeg companion (optional, advanced)":
     - switch it on and accept the "native messaging" permission the browser asks for
     - type the FFmpeg folder (the one with ffmpeg.exe and ffprobe.exe; a parent folder that contains a "bin" folder also works)
     - press "Check the companion": it should say that the companion is ready and name your FFmpeg version.
4. Open a video that HIB can not play (the card "Save this video"). HIB now converts it and plays it. Starting takes a few seconds.

Choices (Tools page)
--------------------
Largest picture   1080p is recommended. A 4K 4:4:4 12-bit video converts at about 2.5x real time on an 8-core desktop CPU at 1080p. 4K60 may need 720p or a graphics-card encoder.
Video encoder     "Automatic" is software x264 (works on every computer). AMD AMF / NVIDIA NVENC / Intel Quick Sync use the graphics card if your FFmpeg has them.

What it does and does not do (security)
---------------------------------------
* The browser starts it (native messaging) only when the add-on asks. Only the HIB add-on is allowed to start it (see hib_companion_host.json).
* It serves the converted video on 127.0.0.1 (this computer only), on a random port, behind a random secret that only HIB receives. Other programs and web pages can not read it
  (wrong secret = 404; a foreign "Host" header = 403).
* It accepts only http / https addresses. It never reads files from your disk, and it tells FFmpeg to allow only network protocols (no file:, concat:, ...).
* It runs FFmpeg at below-normal priority, writes only temporary segment files (deleted when you stop watching or close the player) and a small log file (hib_companion.log) next to the program.
* If the companion or the browser is closed or killed, FFmpeg ends with it. Leftover temporary folders from a crash are removed the next time it starts.
* The browser permission "nativeMessaging" is optional: it is only requested when you switch the option on, and given back when you switch it off.

Limits (first version)
----------------------
* Windows setup scripts only (the program itself is plain Python and could be registered by hand elsewhere).
* Colours of HDR / wide-gamut videos are converted to SDR without tone mapping, so they can look flat.
* Output is stereo AAC. Subtitles are not included. Live streams (no known length) are not supported.
* Seeking restarts the conversion: expect about 5 to 10 seconds after a jump.
* Only the video HIB could not play is converted; everything else plays as before.

If something does not work
--------------------------
* Run check_companion.bat: it shows whether the registration and FFmpeg were found.
* HIB > Tools > "Check the companion" shows the same, with the reason if it is not ready.
* hib_companion.log (next to hib_companion.py) lists what it did.
* "No such native application": run install_companion.bat.   "FFmpeg was NOT found": fix the folder in the Tools page.

Removing it
-----------
Run uninstall_companion.bat (removes the registration), switch the option off in HIB, and delete this folder.

Version 1.1.0 (with HIB 3.1.387): DOWNLOAD
    The HIB player's Download button (Tools > player download button) saves the playing video as ONE .mkv file through this companion:
    picture + sound + the subtitle tracks you tick (a small list appears when there is more than one). FFmpeg copies the streams, nothing
    is re-encoded. The file goes to the browser's download folder. A host that refuses FFmpeg (some Cloudflare-protected video hosts) is
    fetched by the browser instead, and the companion then joins the pieces and the subtitles into the .mkv (the pieces are deleted).
    Click the progress circle to cancel. Without the companion the button saves separate files as before.
    After updating hib_companion.py, restart the browser (or switch the companion off and on) so the new version is started.

1.2.0 - styled subtitles in the downloaded MKV
  SRT and WebVTT subtitles are turned into a styled ASS track while muxing (canvas 1920x1080, Arial Bold 54,
  white with a 3 px black outline and a soft shadow, 20 from the bottom). Subtitles that arrive as ASS keep
  their own styles. To change the look, edit ASS_STYLE in hib_companion.py.

1.2.1 - "3D" subtitle look
  Arial Bold 58 (1080 canvas), white, thin crisp dark-purple outline (2.5), solid shadow offset down-right (3.5),
  margins 20 at the bottom and sides.

1.2.2 - thinner subtitle shadow
  The shadow of the styled subtitle track is 2.25 instead of 3.5, so the text looks less heavy.
