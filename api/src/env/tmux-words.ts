// How tmux 3.4 says there is no server at all: no socket file, or a socket
// nobody answers on. Any other trouble reaching one (no permission) isn't
// that. One reading for every tmux Hestia runs: its own (multiplexer/tmux/),
// the user's (external-tmux/) and the scrub of a server's secrets (programs/child-env.ts).
export const NO_SERVER_RE = /^(?:no server running on |error connecting to .*\(No such file or directory\))/m;
