# Setup: one install line, then tandem demo builds sample projects.
Output demo/media/clips/09-setup.mp4
Source demo/tapes/_setup.tape
Hide
Type "cd $(mktemp -d); clear"
Enter
Sleep 1s
Show
Type "tandem --version"
Enter
Sleep 2s
Type "tandem demo -d ."
Enter
Sleep 6s
Type "ls"
Enter
Sleep 2s
Type "clear; tandem --help | head -32"
Enter
Sleep 6s
Source demo/tapes/_end.tape
