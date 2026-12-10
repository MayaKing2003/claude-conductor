# Setup: one install line, then baton demo builds sample projects.
Output demo/media/clips/09-setup.mp4
Source demo/tapes/_setup.tape
Hide
Type "cd $(mktemp -d); clear"
Enter
Sleep 1s
Show
Type "baton --version"
Enter
Sleep 2s
Type "baton demo -d ."
Enter
Sleep 6s
Type "ls"
Enter
Sleep 2s
Type "clear; baton --help | head -32"
Enter
Sleep 6s
Source demo/tapes/_end.tape
