# Shared by every clip: fresh demo projects in a temp folder, a private tmux server with a
# plain prompt, and scripted stand-in agents (no model calls). Leaves you in 2-halfway.
Require tmux
Set Shell "bash"
Set FontSize 16
Set Width 1600
Set Height 900
Set Padding 16
Set TypingSpeed 50ms
Set Theme "Catppuccin Mocha"

Hide
Type `tmux -L tandem-vhs kill-server 2>/dev/null; export TAM_TMUX_SOCKET=tandem-vhs PATH=$PWD/demo/tapes/bin:$PATH PS1='$ ' TAM_AGENT_CMD="node $PWD/src/demo/stand-in.mjs"; tmux -L tandem-vhs -f demo/tapes/tmux.conf start-server; D=$(mktemp -d); tandem demo -d $D >/dev/null 2>&1; cd $D/2-halfway; clear`
Enter
Sleep 6s
