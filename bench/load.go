// A closed-loop HTTP/1.1 client. Read and verify every response before
// reusing a connection. Keep the driver outside the workerd process.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

func number(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		panic(s)
	}
	return n
}

func main() {
	endpoint, pid := os.Args[1], os.Args[2]
	clients, n := number(os.Args[3]), number(os.Args[4])
	transport := &http.Transport{MaxIdleConnsPerHost: clients, DisableCompression: true}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport, Timeout: 5 * time.Second}
	cpu := func() int64 {
		// CPU time scheduled on the single workerd event-loop thread.
		raw, err := os.ReadFile("/proc/" + pid + "/schedstat")
		if err != nil {
			panic(err)
		}
		ns, err := strconv.ParseInt(strings.Fields(string(raw))[0], 10, 64)
		if err != nil || ns == 0 {
			panic("Linux schedstat required")
		}
		return ns
	}
	type requestCase struct{ path, body, expected string }
	cases := []requestCase{
		{"/health", "", "ok"},
		{"/api/42?tab=info", "", `{"id":"42"}`},
		{"/size", strings.Repeat("a", 1024), "1024"},
		{"/valid-json", "[" + strings.Repeat("1,", 2047) + "1]", "valid"},
	}
	if len(os.Args) > 5 && os.Args[5] == "router" {
		cases = []requestCase{
			{"/health", "", `{"id":0,"capture":""}`},
			{"/users/42?tab=info", "", `{"id":7,"capture":"42"}`},
			{"/assets/css/app.css", "", `{"id":8,"capture":"css/app.css"}`},
			{"/org/a/items/42", "", `{"id":9,"capture":"a/items/42"}`},
		}
	}
	captures := len(os.Args) > 5 && os.Args[5] == "captures"
	if captures {
		cases = nil
		for _, length := range []int{64, 1024, 8184} {
			tail := strings.Repeat("x", length)
			cases = append(cases, requestCase{"/assets/" + tail, "", `{"id":8,"capture":"` + tail + `"}`})
		}
	}
	var cycle []requestCase
	if len(os.Args) > 5 && os.Args[5] == "large" {
		cases = []requestCase{{"rotating hits", "", ""}}
		for i := 0; i < 256; i++ {
			id := (i*73 + 19) % 256
			cycle = append(cycle, requestCase{
				path:     fmt.Sprintf("/r%04d/%d", id, i),
				expected: fmt.Sprintf(`{"id":%d,"capture":"%d"}`, id, i),
			})
		}
	}
	var fixtures []struct {
		Path, Body, Expected, Label string
		Status                      int
	}
	if len(os.Args) > 5 && (os.Args[5] == "json" || os.Args[5] == "events") {
		if len(os.Args) != 7 {
			panic("expected a fixture file")
		}
		data, err := os.ReadFile(os.Args[6])
		if err != nil {
			panic(err)
		}
		if err := json.Unmarshal(data, &fixtures); err != nil {
			panic(err)
		}
		if len(fixtures) == 0 {
			panic("expected at least one JSON fixture")
		}
		cases = nil
		for _, f := range fixtures {
			cases = append(cases, requestCase{f.Path, f.Body, f.Expected})
		}
	}
	for index, scenario := range cases {
		status := 200
		label := scenario.path
		if len(fixtures) > 0 {
			status = fixtures[index].Status
			label = fixtures[index].Label
		}
		method := "GET"
		if scenario.body != "" || len(fixtures) > 0 {
			method = "POST"
		}
		run := func(count int) []int64 {
			latency := make([]int64, count)
			var wg sync.WaitGroup
			for j := 0; j < clients; j++ {
				wg.Add(1)
				go func(j int) {
					defer wg.Done()
					for i := j; i < count; i += clients {
						c := scenario
						if len(cycle) != 0 {
							c = cycle[i%len(cycle)]
						}
						req, err := http.NewRequest(method, endpoint+c.path, strings.NewReader(c.body))
						if err != nil {
							panic(err)
						}
						if c.path == "/batch" || c.path == "/events" {
							req.Header.Set("Content-Type", "application/x-ndjson")
						} else if method == "POST" {
							req.Header.Set("Content-Type", "application/json")
						}
						start := time.Now()
						r, err := client.Do(req)
						if err != nil {
							panic(err)
						}
						data, err := io.ReadAll(r.Body)
						r.Body.Close()
						latency[i] = time.Since(start).Nanoseconds()
						if err != nil || r.StatusCode != status || !bytes.Equal(data, []byte(c.expected)) {
							panic(fmt.Sprintf("%s returned %d %q %v", c.path, r.StatusCode, data, err))
						}
					}
				}(j)
			}
			wg.Wait()
			return latency
		}
		run(2000)
		before := cpu()
		start := time.Now()
		times := run(n)
		duration := time.Since(start)
		used := cpu() - before
		sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
		if captures {
			label = fmt.Sprintf("/assets/ (%d-byte capture)", len(label)-len("/assets/"))
		}
		json.NewEncoder(os.Stdout).Encode(map[string]any{
			"path": label, "bytes": len(scenario.body), "rps": float64(n) / duration.Seconds(),
			"p50_us": float64(times[n/2]) / 1000, "p95_us": float64(times[95*n/100]) / 1000,
			"main_cpu_us": float64(used) / float64(n) / 1000,
		})
	}
}
