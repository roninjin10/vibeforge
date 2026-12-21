// Local closed-loop HTTP/1.1 client for the v2 Web Frameworks Benchmark.
// Reuse one connection per worker and check every response outside the server.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"time"
)

var addr = "127.0.0.1:3000" // The paired run builds a second client for port 3001.

type example struct{ wire, want, exact []byte }
type client struct {
	net.Conn
	reader *bufio.Reader
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func read(file string) []byte { b, e := os.ReadFile(file); check(e); return b }
func dial() client {
	c, e := net.DialTimeout("tcp", addr, 3*time.Second)
	check(e)
	return client{c, bufio.NewReader(c)}
}
func (c client) send(wire []byte, status int) []byte {
	check(c.SetDeadline(time.Now().Add(5 * time.Second)))
	_, e := c.Write(wire)
	check(e)
	r, e := http.ReadResponse(c.reader, nil)
	check(e)
	b, e := io.ReadAll(r.Body)
	check(e)
	check(r.Body.Close())
	if r.StatusCode != status || r.Close || r.Header.Get("Content-Encoding") != "" ||
		(status == 200 && len(b) > 0 && !bytes.HasPrefix([]byte(r.Header.Get("Content-Type")), []byte("application/json"))) {
		panic(fmt.Sprintf("unexpected response %d, headers %v, body %.180s", r.StatusCode, r.Header, b))
	}
	return b
}
func wire(method, path, typ string, body []byte) []byte {
	var h string
	if method == "POST" {
		h = fmt.Sprintf("Content-Type: %s\r\nContent-Length: %d\r\n", typ, len(body))
	}
	return append([]byte(method+" "+path+" HTTP/1.1\r\nHost: "+addr+"\r\nAccept-Encoding: identity\r\nConnection: keep-alive\r\n"+h+"\r\n"), body...)
}
func cases(route string) []example {
	var out []example
	fixture := read("deserialization.json")
	file := bytes.Repeat(read("upload.bin"), 64)
	ids := regexp.MustCompile(`"id":\d+`)
	for n := 0; n < 64; n++ {
		method, path, typ := "GET", "/", ""
		var body, want []byte
		id := fmt.Sprintf("%08d", n*97123)
		seed := fmt.Sprintf("sample%c%c", 'a'+n/26, 'a'+n%26)
		token := fmt.Sprintf("123456654321100001%06d%06d", 100000+n, 900000-n*53)
		switch route {
		case "root":
		case "post":
			method, path, typ = "POST", "/user", "text/plain"
		case "id":
			path = "/user/" + id
			want = []byte(`{"id":"` + id + `"}`)
		case "encode":
			path = "/serialization?seed=" + seed
			rows := make([]map[string]string, 100)
			for j := range rows {
				rows[j] = map[string]string{"seed": seed}
			}
			want, _ = json.Marshal(rows)
		case "decode":
			method, path, typ = "POST", "/deserialization", "application/json"
			count, sum := 0, 0
			body = ids.ReplaceAllFunc(fixture, func(b []byte) []byte {
				x := 100000 + count
				if count < 5 {
					x, _ = strconv.Atoi(token[count*6 : count*6+6])
				}
				count++
				sum += x
				return []byte(fmt.Sprintf(`"id":%d`, x))
			})
			if count != 100 {
				panic("bad JSON fixture")
			}
			want = []byte(fmt.Sprintf(`{"count":100,"checksum":%d}`, sum))
		case "upload":
			method, path, typ = "POST", "/upload", "multipart/form-data; boundary=benchmark-boundary"
			if len(file) != 262144 {
				panic("bad upload fixture")
			}
			copy(file, token)
			body = append([]byte("--benchmark-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"payload.bin\"\r\nContent-Type: application/octet-stream\r\n\r\n"), file...)
			body = append(body, []byte("\r\n--benchmark-boundary--\r\n")...)
			want = []byte(fmt.Sprintf(`{"first_byte":%d,"last_byte":%d,"checksum":"%x"}`, file[0], file[len(file)-1], sha256.Sum256(file)))
		default:
			panic(route)
		}
		out = append(out, example{wire(method, path, typ, body), want, nil})
	}
	return out
}
func validate(c client, ex []example) {
	for i, x := range ex {
		actual := c.send(x.wire, 200)
		if !bytes.Equal(actual, x.want) {
			var got, expected any
			check(json.Unmarshal(actual, &got))
			check(json.Unmarshal(x.want, &expected))
			if !reflect.DeepEqual(got, expected) {
				panic(fmt.Sprintf("wrong result %.180s expected %.180s", actual, x.want))
			}
		}
		ex[i].exact = actual
	}
}
func main() {
	if os.Args[1] == "check" {
		c := dial()
		defer c.Close()
		for _, route := range []string{"root", "post", "id", "encode", "decode", "upload"} {
			validate(c, cases(route))
		}
		c.send(wire("GET", "/user/42", "", nil), 400)
		c.send(wire("GET", "/serialization?seed=INVALID", "", nil), 400)
		c.send(wire("POST", "/deserialization", "application/json", []byte("{}")), 400)
		c.send(wire("POST", "/upload", "text/plain", nil), 415)
		return
	}
	ex := cases(os.Args[1])
	c := dial()
	validate(c, ex)
	c.Close()
	parallel, e := strconv.Atoi(os.Args[2])
	check(e)
	duration, e := time.ParseDuration(os.Args[3])
	check(e)
	var ready, done sync.WaitGroup
	ready.Add(parallel)
	done.Add(parallel)
	times := make([][]int64, parallel)
	start := make(chan struct{})
	var begin, end time.Time
	for k := 0; k < parallel; k++ {
		go func(k int) {
			defer done.Done()
			conn := dial()
			defer conn.Close()
			samples := make([]int64, 0, 65536)
			i := k
			request := func() {
				x := ex[i%len(ex)]
				i++
				if !bytes.Equal(conn.send(x.wire, 200), x.exact) {
					panic("response changed under load")
				}
			}
			for w := 0; w < 32; w++ {
				request()
			}
			ready.Done()
			<-start
			for t := time.Now(); t.Before(end); t = time.Now() {
				request()
				samples = append(samples, time.Since(t).Nanoseconds())
			}
			times[k] = samples
		}(k)
	}
	ready.Wait()
	begin = time.Now()
	end = begin.Add(duration)
	close(start)
	done.Wait()
	seconds := time.Since(begin).Seconds()
	var all []int64
	for _, a := range times {
		all = append(all, a...)
	}
	sort.Slice(all, func(i, j int) bool { return all[i] < all[j] })
	percentile := func(p int) float64 { return float64(all[(len(all)-1)*p/100]) / 1e6 }
	check(json.NewEncoder(os.Stdout).Encode(map[string]any{"route": os.Args[1], "connections": parallel, "requests": len(all), "seconds": seconds, "rps": float64(len(all)) / seconds, "p50ms": percentile(50), "p99ms": percentile(99)}))
}
