// Command backend runs the Bomberman DOM HTTP + WebSocket server: it serves
// the static frontend (frontend/, unmodified) and upgrades /ws connections
// into the lobby.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"bomberman-dom/backend/lobby"
	"bomberman-dom/backend/websocket"
)

var contentTypes = map[string]string{
	".css":  "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".png":  "image/png",
	".svg":  "image/svg+xml",
}

func projectRoot() string {
	_, file, _, _ := runtime.Caller(0)
	// This file lives at <root>/backend/main.go.
	return filepath.Dir(filepath.Dir(file))
}

func resolveInside(root, relativePath string) string {
	resolved := filepath.Join(root, relativePath)
	if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
		return resolved
	}
	return ""
}

func newStaticHandler(root string) http.HandlerFunc {
	frontendRoot := filepath.Join(root, "frontend")

	resolve := func(pathname string) string {
		if pathname == "/" {
			return filepath.Join(frontendRoot, "index.html")
		}
		if strings.HasPrefix(pathname, "/frontend/") {
			return resolveInside(frontendRoot, strings.TrimPrefix(pathname, "/frontend/"))
		}
		return ""
	}

	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}

		filePath := resolve(r.URL.Path)
		if filePath == "" || !strings.HasPrefix(filePath, root+string(filepath.Separator)) {
			http.NotFound(w, r)
			return
		}

		info, err := os.Stat(filePath)
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}

		body, err := os.ReadFile(filePath)
		if err != nil {
			http.NotFound(w, r)
			return
		}

		contentType := contentTypes[filepath.Ext(filePath)]
		if contentType == "" {
			contentType = "application/octet-stream"
		}
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Write(body)
	}
}

func main() {
	root := projectRoot()
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	l := lobby.New(lobby.Options{})

	mux := http.NewServeMux()
	mux.Handle("/", newStaticHandler(root))
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		conn := websocket.Accept(w, r)
		if conn != nil {
			l.AddConnection(conn)
		}
	})

	server := &http.Server{Addr: ":" + port, Handler: mux}

	go func() {
		log.Printf("Bomberman DOM is running at http://localhost:%s", port)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	shutdown := make(chan os.Signal, 1)
	signal.Notify(shutdown, syscall.SIGINT, syscall.SIGTERM)
	<-shutdown

	l.Destroy()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx)
}
