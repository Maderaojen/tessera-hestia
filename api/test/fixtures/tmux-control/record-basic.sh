#!/bin/bash
# Records basic.txt (ADR 0111): output escaping, resize, a pane change and %exit. `bash record-basic.sh > <version>/basic.txt`, then drop the last line (the client's exit code).
unset TMUX TMUX_PANE
S=hestia-ccsample; tmux -L $S kill-server 2>/dev/null
tmux -L $S -f /dev/null new-session -d -s s1 -x 100 -y 30 'env PS1="$ " bash --norc -i'
{
  sleep 0.3; echo 'list-panes -F "#{pane_id} #{pane_width}x#{pane_height}"'
  sleep 0.2; tmux -L $S send-keys -t s1 -l $'printf "\\033[31mred\\033[0m \xc3\xa9 \xe4\xb8\xad \\\\\\\\ tab\\there\\n"' \; send-keys -t s1 Enter
  sleep 0.4; tmux -L $S resize-window -t s1 -x 80 -y 24
  sleep 0.3; tmux -L $S split-window -t s1 -d; sleep 0.2; tmux -L $S select-pane -t s1 -D
  sleep 0.3; tmux -L $S kill-session -t s1
  sleep 0.3
} | tmux -L $S -C attach -t s1 -f ignore-size,pause-after=5
echo "client exit=$?"
tmux -L $S kill-server 2>/dev/null; true
