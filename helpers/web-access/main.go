// The Abadika web access helper (MP-ADR-018 Amendment 3, MP-WP40).
//
// It puts the app's loopback cloud gateway behind Tailscale Funnel with tsnet.
// Abadika starts it, and talks to it in JSON lines over stdin and stdout:
//
//   - the start message brings the target, a per-start secret and the saved
//     state; nothing secret is on the command line or in the environment;
//   - every state change goes back to Abadika, which keeps it encrypted: no
//     node key or certificate key is written to disk by this program;
//   - it exits when Abadika stops sending heartbeats.
//
// It never logs: the sign-in link is a credential.
package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

const (
	secretHeader     = "X-Abadika-Helper"
	heartbeatTimeout = 4 * time.Second
	maxLine          = 1 << 20
	signInTimeout    = 10 * time.Minute
)

type command struct {
	Type     string            `json:"type"`
	Hostname string            `json:"hostname,omitempty"`
	Target   string            `json:"target,omitempty"`
	Secret   string            `json:"secret,omitempty"`
	Dir      string            `json:"dir,omitempty"`
	State    map[string]string `json:"state,omitempty"`
}

type event struct {
	Type  string  `json:"type"`
	Key   string  `json:"key,omitempty"`
	Value *string `json:"value,omitempty"`
	URL   string  `json:"url,omitempty"`
	What  string  `json:"what,omitempty"`
	Host  string  `json:"host,omitempty"`
	Code  string  `json:"code,omitempty"`
}

type output struct {
	mu  sync.Mutex
	enc *json.Encoder
}

func (o *output) send(e event) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.enc.Encode(e)
}

// pipeStore keeps tsnet's state in memory and hands every change to Abadika.
type pipeStore struct {
	mu     sync.Mutex
	values map[ipn.StateKey][]byte
	out    *output
}

func newPipeStore(saved map[string]string, out *output) (*pipeStore, error) {
	store := &pipeStore{values: map[ipn.StateKey][]byte{}, out: out}
	for key, value := range saved {
		decoded, err := base64.StdEncoding.DecodeString(value)
		if err != nil {
			return nil, errors.New("saved state is not readable")
		}
		store.values[ipn.StateKey(key)] = decoded
	}
	return store, nil
}

func (s *pipeStore) ReadState(id ipn.StateKey) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, ok := s.values[id]
	if !ok {
		return nil, ipn.ErrStateNotExist
	}
	return append([]byte(nil), value...), nil
}

func (s *pipeStore) WriteState(id ipn.StateKey, value []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := event{Type: "state", Key: string(id)}
	if value == nil {
		delete(s.values, id)
	} else {
		s.values[id] = append([]byte(nil), value...)
		encoded := base64.StdEncoding.EncodeToString(value)
		e.Value = &encoded
	}
	return s.out.send(e)
}

// gatewayTarget accepts only a loopback address with a port.
func gatewayTarget(raw string) (*url.URL, error) {
	host, port, err := net.SplitHostPort(raw)
	if err != nil || host != "127.0.0.1" || port == "" {
		return nil, errors.New("target must be on 127.0.0.1")
	}
	return &url.URL{Scheme: "http", Host: raw}, nil
}

// proxy forwards to the gateway. Whatever an outside caller sent to look like
// the helper or a forwarder is removed before the secret is added.
func proxy(target *url.URL, secret string) http.Handler {
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			for name := range r.Out.Header {
				lower := strings.ToLower(name)
				if strings.HasPrefix(lower, "x-abadika-") || strings.HasPrefix(lower, "x-forwarded-") ||
					strings.HasPrefix(lower, "tailscale-") || lower == "forwarded" || lower == "x-real-ip" {
					delete(r.Out.Header, name)
				}
			}
			r.SetURL(target)
			r.Out.Host = r.In.Host
			r.Out.Header.Set(secretHeader, secret)
		},
		ErrorLog: log.New(io.Discard, "", 0),
	}
}

// keyFilesOnDisk reports private key material under dir. tsnet is told to keep
// certificates in the state store; if a future version stops doing that, the
// helper stops instead of leaving keys on disk.
func keyFilesOnDisk(dir string) bool {
	found := false
	_ = filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			name := strings.ToLower(entry.Name())
			if strings.HasSuffix(name, ".key") || strings.HasSuffix(name, ".pem") || name == "tailscaled.state" {
				found = true
				_ = os.Remove(path)
			}
		}
		return nil
	})
	return found
}

func readCommand(in *bufio.Reader) (command, error) {
	var line []byte
	for {
		part, prefix, err := in.ReadLine()
		if err != nil {
			return command{}, err
		}
		line = append(line, part...)
		if len(line) > maxLine {
			return command{}, errors.New("command too long")
		}
		if !prefix {
			break
		}
	}
	var c command
	if err := json.Unmarshal(line, &c); err != nil {
		return command{}, err
	}
	return c, nil
}

// watchParent ends the process when Abadika goes quiet, closes the pipe or
// asks for a stop.
func watchParent(in *bufio.Reader, stop func()) {
	timer := time.AfterFunc(heartbeatTimeout, stop)
	for {
		c, err := readCommand(in)
		if err != nil || c.Type == "stop" {
			stop()
			return
		}
		if c.Type == "ping" {
			timer.Reset(heartbeatTimeout)
		}
	}
}

// fail reports a stable code; Abadika shows plain words for it.
type failure string

func (f failure) Error() string { return string(f) }

func run(ctx context.Context, start command, out *output) error {
	target, err := gatewayTarget(start.Target)
	if err != nil || len(start.Secret) < 32 || start.Dir == "" || start.Hostname == "" {
		return failure("bad_start")
	}
	store, err := newPipeStore(start.State, out)
	if err != nil {
		return failure("bad_state")
	}
	server := &tsnet.Server{
		Hostname: start.Hostname,
		Dir:      start.Dir,
		Store:    store,
		Logf:     func(string, ...any) {},
		UserLogf: func(string, ...any) {},
	}
	defer server.Close()
	if err := server.Start(); err != nil {
		return failure("start_failed")
	}
	client, err := server.LocalClient()
	if err != nil {
		return failure("start_failed")
	}

	// Sign-in: hand over the link and wait until the node is running.
	deadline := time.Now().Add(signInTimeout)
	sentURL, sentHTTPS := "", false
	var domain string
	for domain == "" {
		status, err := client.StatusWithoutPeers(ctx)
		if err != nil {
			return failure("status_failed")
		}
		switch {
		case status.BackendState == "Running" && len(status.CertDomains) > 0:
			domain = status.CertDomains[0]
			continue
		case status.BackendState == "Running" && !sentHTTPS:
			sentHTTPS = true
			_ = out.send(event{Type: "need", What: "https", URL: "https://login.tailscale.com/admin/dns"})
		case status.AuthURL != "" && status.AuthURL != sentURL:
			sentURL = status.AuthURL
			_ = out.send(event{Type: "auth_url", URL: status.AuthURL})
		}
		if time.Now().After(deadline) {
			return failure("sign_in_timeout")
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(time.Second):
		}
	}

	// Funnel: offer the one-click approval link until the tailnet allows it.
	sentFunnel := ""
	for {
		status, err := client.StatusWithoutPeers(ctx)
		if err != nil || status.Self == nil {
			return failure("status_failed")
		}
		if ipn.CheckFunnelAccess(443, status.Self) == nil {
			break
		}
		link := "https://login.tailscale.com/admin/acls"
		if answer, err := client.QueryFeature(ctx, "funnel"); err == nil && answer.URL != "" {
			link = answer.URL
		}
		if link != sentFunnel {
			sentFunnel = link
			_ = out.send(event{Type: "need", What: "funnel", URL: link})
		}
		if time.Now().After(deadline) {
			return failure("funnel_not_enabled")
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(3 * time.Second):
		}
	}

	listener, err := server.ListenFunnel("tcp", ":443")
	if err != nil {
		return failure("funnel_failed")
	}
	defer listener.Close()
	if err := out.send(event{Type: "running", Host: strings.TrimSuffix(domain, ".")}); err != nil {
		return nil
	}
	go func() {
		for {
			if keyFilesOnDisk(start.Dir) {
				_ = out.send(event{Type: "error", Code: "key_on_disk"})
				os.Exit(1)
			}
			time.Sleep(time.Second)
		}
	}()
	httpServer := &http.Server{
		Handler:           proxy(target, start.Secret),
		ReadHeaderTimeout: 10 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	go func() {
		<-ctx.Done()
		_ = httpServer.Close()
	}()
	if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return failure("serve_failed")
	}
	return nil
}

func main() {
	log.SetOutput(io.Discard)
	os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")
	// tsnet keeps certificate keys in the custom state store only when it
	// believes it runs in Kubernetes; anywhere else it writes them to disk.
	os.Setenv("KUBERNETES_SERVICE_HOST", "abadika")
	os.Setenv("KUBERNETES_SERVICE_PORT", "0")

	out := &output{enc: json.NewEncoder(os.Stdout)}
	in := bufio.NewReaderSize(os.Stdin, 64*1024)
	start, err := readCommand(in)
	if err != nil || start.Type != "start" {
		os.Exit(2)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go watchParent(in, func() {
		cancel()
		// Give the listener a moment, then leave whatever is still running.
		time.Sleep(500 * time.Millisecond)
		os.Exit(0)
	})
	if err := run(ctx, start, out); err != nil {
		var code failure
		if !errors.As(err, &code) {
			code = "failed"
		}
		_ = out.send(event{Type: "error", Code: string(code)})
		os.Exit(1)
	}
}
