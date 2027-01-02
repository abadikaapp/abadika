package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tailscale.com/ipn"
)

func TestTargetMustBeLoopback(t *testing.T) {
	if _, err := gatewayTarget("127.0.0.1:43732"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"0.0.0.0:43732", "localhost:43732", "example.com:80", "127.0.0.1", "http://127.0.0.1:1"} {
		if _, err := gatewayTarget(bad); err == nil {
			t.Fatalf("%s accepted", bad)
		}
	}
}

func TestOutsideHeadersCannotPoseAsTheHelper(t *testing.T) {
	var seen http.Header
	var host string
	backend := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		seen, host = r.Header.Clone(), r.Host
	}))
	defer backend.Close()
	target, _ := url.Parse(backend.URL)
	request := httptest.NewRequest("GET", "https://machine.example.ts.net/mcp", nil)
	request.Header.Set("X-Abadika-Helper", "forged")
	request.Header.Set("X-Forwarded-Host", "forged")
	request.Header.Set("Forwarded", "host=forged")
	request.Header.Set("Tailscale-User-Login", "forged")
	request.Header.Set("Authorization", "Bearer synthetic")
	proxy(target, "the-real-per-start-secret").ServeHTTP(httptest.NewRecorder(), request)

	if got := seen.Values("X-Abadika-Helper"); len(got) != 1 || got[0] != "the-real-per-start-secret" {
		t.Fatalf("helper header: %q", got)
	}
	for _, name := range []string{"X-Forwarded-Host", "X-Forwarded-For", "Forwarded", "Tailscale-User-Login"} {
		if seen.Get(name) != "" {
			t.Fatalf("%s reached the gateway", name)
		}
	}
	if seen.Get("Authorization") != "Bearer synthetic" || host != "machine.example.ts.net" {
		t.Fatalf("authorization or host changed: %q", host)
	}
}

func TestStateGoesToTheParentAndStartsFromWhatItSent(t *testing.T) {
	var written bytes.Buffer
	out := &output{enc: json.NewEncoder(&written)}
	store, err := newPipeStore(map[string]string{"saved": "aGVsbG8="}, out)
	if err != nil {
		t.Fatal(err)
	}
	if value, err := store.ReadState("saved"); err != nil || string(value) != "hello" {
		t.Fatal(value, err)
	}
	if _, err := store.ReadState("missing"); !errors.Is(err, ipn.ErrStateNotExist) {
		t.Fatal(err)
	}
	if err := store.WriteState("node", []byte("key")); err != nil {
		t.Fatal(err)
	}
	if err := store.WriteState("saved", nil); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(written.String()), "\n")
	if lines[0] != `{"type":"state","key":"node","value":"a2V5"}` || lines[1] != `{"type":"state","key":"saved"}` {
		t.Fatal(lines)
	}
	if _, err := newPipeStore(map[string]string{"x": "%"}, out); err == nil {
		t.Fatal("unreadable state accepted")
	}
}

func TestKeyFilesAreFoundAndRemoved(t *testing.T) {
	dir := t.TempDir()
	if keyFilesOnDisk(dir) {
		t.Fatal("empty folder reported")
	}
	certs := filepath.Join(dir, "certs")
	if err := os.MkdirAll(certs, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(certs, "machine.example.ts.net.key")
	if err := os.WriteFile(path, []byte("synthetic"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !keyFilesOnDisk(dir) {
		t.Fatal("key file not found")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("key file left behind")
	}
}

func TestStartIsRefusedWithoutASecret(t *testing.T) {
	var written bytes.Buffer
	out := &output{enc: json.NewEncoder(&written)}
	err := run(t.Context(), command{Target: "127.0.0.1:1", Dir: t.TempDir(), Hostname: "x", Secret: "short"}, out)
	if err == nil || err.Error() != "bad_start" {
		t.Fatal(err)
	}
	if _, err := readCommand(bufio.NewReader(strings.NewReader("not json\n"))); err == nil {
		t.Fatal("bad command accepted")
	}
}
