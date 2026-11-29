package handler

import (
	"sync"
	"time"
)

type fixedWindowHit struct {
	reset time.Time
	count int
}

// fixedWindowLimiter is an in-memory fixed-window counter. It is
// intentionally small and dependency-free: the API is single-process and
// auth throttling only needs best-effort abuse resistance, not exact
// distributed accounting.
type fixedWindowLimiter struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	now    func() time.Time
	hits   map[string]fixedWindowHit
}

func newFixedWindowLimiter(limit int, window time.Duration) *fixedWindowLimiter {
	return &fixedWindowLimiter{
		limit:  limit,
		window: window,
		now:    time.Now,
		hits:   map[string]fixedWindowHit{},
	}
}

func (l *fixedWindowLimiter) allow(key string) bool {
	if l == nil || l.limit <= 0 {
		return true
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	hit := l.hits[key]
	if hit.reset.IsZero() || !now.Before(hit.reset) {
		hit = fixedWindowHit{reset: now.Add(l.window)}
	}
	hit.count++
	allowed := hit.count <= l.limit
	l.hits[key] = hit

	// Bound memory when many source IPs scan the endpoint. Entries are
	// cheap to rebuild; eviction only happens once the map is large.
	if len(l.hits) > 1024 {
		for k, entry := range l.hits {
			if !now.Before(entry.reset) {
				delete(l.hits, k)
			}
		}
	}
	return allowed
}
