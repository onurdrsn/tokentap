# tokentap README demo. Regenerate from the repo root:
#   pnpm run build && vhs docs/demo.tape
# Everything runs on synthetic demo data: offline, no real usage is shown.

Output docs/demo.gif

Require node

Set Shell "bash"
Set Theme "GitHub Dark"
Set FontSize 14
Set Width 1180
Set Height 960
Set Padding 24
Set LineHeight 1.15
Set TypingSpeed 55ms
Set Framerate 24
Set PlaybackSpeed 1.0
Set CursorBlink false
Set WindowBar Colorful
Set BorderRadius 8
Set Margin 0

# Hidden setup: plain prompt, and `tokentap` points at the local build.
Hide
Type `export PS1='\[\e[32m\]$\[\e[0m\] ' FORCE_COLOR=1; unset NO_COLOR` Enter
Type `alias tokentap='node dist/index.js'` Enter
Type "clear" Enter
Show

Sleep 600ms
Type "tokentap demo"
Sleep 400ms
Enter
Sleep 5s

Hide
Type "clear" Enter
Show
Sleep 300ms
Type "tokentap demo --audit"
Sleep 400ms
Enter
Sleep 6s

Hide
Type "clear" Enter
Show
Sleep 300ms
Type "tokentap demo --optimize"
Sleep 400ms
Enter
Sleep 7s
