# Records the halfway demo (scripted agents, no model calls): `vhs demo/tapes/halfway.tape`
# from the repo root. Writes demo/media/halfway.mp4, halfway.gif and the screenshots.
Output demo/media/halfway.mp4
Output demo/media/halfway.gif

Require tmux
Set Shell "bash"
Set FontSize 16
Set Width 1600
Set Height 900
Set Padding 16
Set TypingSpeed 60ms
Set Theme "Catppuccin Mocha"

Hide
Type `export TAM_TMUX_SOCKET=tandem-vhs PATH=$PWD/demo/tapes/bin:$PATH PS1='$ ' TAM_AGENT_CMD="node $PWD/src/demo/stand-in.mjs"; tmux -L tandem-vhs -f demo/tapes/tmux.conf start-server; D=$(mktemp -d); tandem demo -d $D >/dev/null 2>&1; cd $D/2-halfway; clear`
Enter
Sleep 6s
Show

# 1. the workspace: every state at once
Type "tandem"
Sleep 500ms
Enter
Sleep 4s
Screenshot demo/media/01-halfway-sidebar.png
Sleep 1s

# 2. #2 needs you (selected first), with its context use; ⏎ shows its agent
Type "g"
Sleep 2s
Screenshot demo/media/02-needs-you.png
Enter
Sleep 2.5s
Screenshot demo/media/03-agent-permission-prompt.png
Ctrl+Q
Sleep 1.5s

# 3. a flow partway through (#8)
Type "g"
Sleep 300ms
Type "jjjjjjj"
Sleep 2s
Screenshot demo/media/04-flow-card.png
Sleep 1s

# 4. a subtask waiting its turn on a function (#10)
Type "g"
Sleep 300ms
Type "jjjj"
Sleep 2s
Screenshot demo/media/05-waiting-turn.png
Sleep 1s

# 5. #3's history: its first session rolled over
Type "g"
Sleep 300ms
Type "j"
Sleep 500ms
Type "h"
Sleep 2s
Screenshot demo/media/06-history-rollover.png
Sleep 1s
Escape
Sleep 1s

# 6. checks that failed after the agent said they passed (#5)
Type "g"
Sleep 300ms
Type "jjjjjj"
Sleep 2s
Screenshot demo/media/07-checks-fail.png
Sleep 1s

# 7. settings: switches, every command, files to customize
Type ","
Sleep 1.5s
Screenshot demo/media/08-settings.png
Tab
Sleep 1.5s
Screenshot demo/media/09-settings-commands.png
Tab
Sleep 1.5s
Screenshot demo/media/10-settings-files.png
Escape
Sleep 1s

# 8. leave (agents keep running); the summary the rolled-over session left
Type "q"
Sleep 1.5s
Type "tandem show 3"
Sleep 300ms
Enter
Sleep 3s
Screenshot demo/media/11-rollover-summary.png
Sleep 2s

Hide
Type "tmux -L tandem-vhs kill-server"
Enter
Sleep 1s
