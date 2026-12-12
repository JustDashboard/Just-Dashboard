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
	s.ingressRoutes.put([]string{"just-dashboard-shop"}, time.Now(), 0)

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

// Every verb that adds, puts back or takes away a deployment's route forgets
// the listing, even when it fails, so the merged request record names a new
// route on its next poll rather than up to fifteen seconds later.
func TestIngressRouteVerbsForgetTheListing(t *testing.T) {
	verbs := map[string]func(*Service) error{
		"apply": func(s *Service) error {
			_, err := s.ApplyDeploymentRoute(context.Background(), DeploymentRoute{})
			return err
		},
		"restore": func(s *Service) error {
			return s.RestoreDeploymentRoute(context.Background(), DeploymentRouteSnapshot{Driver: "docker-caddy"})
		},
		"remove": func(s *Service) error {
			return s.RemoveDeploymentRoute(context.Background(), "just-dashboard-shop")
		},
		"retire": func(s *Service) error {
			_, err := s.RetireDeploymentRoute(context.Background(), "just-dashboard-shop")
			return err
		},
	}
	for name, verb := range verbs {
		t.Run(name, func(t *testing.T) {
			// No Docker client: each verb fails before it reaches a container.
			s := &Service{dockerIngress: true, ingressContainer: "ingress"}
			s.ingressRoutes.put([]string{"just-dashboard-old"}, time.Now(), 0)
			if err := verb(s); err == nil {
				t.Fatal("the verb reached a container it was not given")
			}
			if names, ok := s.ingressRoutes.get(time.Now()); ok {
				t.Fatalf("the listing outlived a route verb: %v", names)
			}
		})
	}
}

// The certificate step writes the route a certificate is issued through into
// the ingress's routes and takes it away again, outside the route verbs, so it
// forgets the listing too, failing or not.
func TestIngressCertificateRouteForgetsTheListing(t *testing.T) {
	// A directory that is no URL: the step fails before it writes anything.
	t.Setenv("JD_ACME_DIRECTORY", "not a directory")
	s := &Service{dockerIngress: true, ingressContainer: "ingress"}
	s.ingressRoutes.put([]string{"just-dashboard-certificate-0123"}, time.Now(), 0)
	if _, err := s.ensureDockerCaddyCertificate(context.Background(), &dockerCaddy{}, []string{"shop.example.com"}, nil); err == nil {
		t.Fatal("the certificate step went on without a directory")
	}
	if names, ok := s.ingressRoutes.get(time.Now()); ok {
		t.Fatalf("the listing outlived the certificate step: %v", names)
	}
}

// A listing that was under way when a route changed is not kept: it may have
// been read before the change.
func TestIngressRouteListingFromBeforeAChangeIsNotKept(t *testing.T) {
	var c ingressRouteCache
	asked := c.generation()
	c.forget()
	c.put([]string{"just-dashboard-old"}, time.Now(), asked)
	if names, ok := c.get(time.Now()); ok {
		t.Fatalf("kept a listing from before the change: %v", names)
	}
	c.put([]string{"just-dashboard-new"}, time.Now(), c.generation())
	if names, ok := c.get(time.Now()); !ok || names[0] != "just-dashboard-new" {
		t.Fatalf("names = %v, ok = %v", names, ok)
	}
}
