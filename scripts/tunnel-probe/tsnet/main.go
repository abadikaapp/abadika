// Throwaway MP-WP39 probe: puts the invented-data test server (server.mjs) behind
// Tailscale Funnel with tsnet, without the Tailscale app. No Abadika code.
package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"time"

	"tailscale.com/tsnet"
)

func main() {
	dir := flag.String("dir", "", "state folder (holds the node key; delete it after the test)")
	target := flag.String("target", "http://127.0.0.1:8765", "local test server")
	flag.Parse()
	if *dir == "" {
		log.Fatal("-dir is required")
	}
	backend, err := url.Parse(*target)
	if err != nil || backend.Hostname() != "127.0.0.1" {
		log.Fatal("-target must be on 127.0.0.1")
	}
	// Do not send this node's logs to Tailscale.
	os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")

	started := time.Now()
	server := &tsnet.Server{Hostname: "abadika-probe", Dir: *dir, Logf: func(string, ...any) {}, UserLogf: log.Printf}
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	if _, err := server.Up(ctx); err != nil {
		log.Fatalf("sign in: %v", err)
	}
	log.Printf("signed in after %s", time.Since(started).Round(time.Millisecond))
	listener, err := server.ListenFunnel("tcp", ":443")
	if err != nil {
		log.Fatalf("funnel: %v", err)
	}
	for _, domain := range server.CertDomains() {
		log.Printf("address for the AI app: https://%s/mcp", domain)
	}
	proxy := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
		r.SetURL(backend)
		r.Out.Host = r.In.Host
	}}
	log.Fatal((&http.Server{Handler: proxy, ReadHeaderTimeout: 10 * time.Second}).Serve(listener))
}
