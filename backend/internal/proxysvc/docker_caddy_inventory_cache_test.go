package proxysvc

import (
	"context"
	"reflect"
	"testing"
	"time"
)

// The ingress's routes are listed by an exec in its container, and the
// overview's request record asks for them every ten seconds a tab: a listing
// stands for ingressRoutesFor, and a copy of it is handed out each time.
func TestIngressRouteNamesStandForAWhile(t *testing.T) {
	s := &Service{dockerIngress: true}
	s.ingressRoutes.put([]string{"just-dashboard-shop"}, time.Now())

	// The service has no Docker client: a listing it ran would fail.
	names, err := s.IngressRouteNames(context.Background())
	if err != nil || !reflect.DeepEqual(names, []string{"just-dashboard-shop"}) {
		t.Fatalf("names = %v, err = %v", names, err)
	}
	names[0] = "changed"
	if again, _ := s.ingressRoutes.get(time.Now()); again[0] != "just-dashboard-shop" {
		t.Fatalf("a caller wrote through the cached listing: %v", again)
	}

	if _, ok := s.ingressRoutes.get(time.Now().Add(ingressRoutesFor)); ok {
		t.Fatal("a listing outlived ingressRoutesFor")
	}
	if _, ok := s.ingressRoutes.get(time.Now().Add(-time.Minute)); ok {
		t.Fatal("a listing from the future was answered")
	}
}
