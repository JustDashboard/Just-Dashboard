package dbx

import "testing"

func TestAsksForTLS(t *testing.T) {
	for _, tc := range []struct {
		driver Driver
		dsn    string
		want   bool
	}{
		{DriverPostgres, "postgres://u:p@h:5432/d?sslmode=disable", false},
		{DriverPostgres, "postgres://u:p@h:5432/d", false},
		{DriverPostgres, "postgres://u:p@h:5432/d?sslmode=require", true},
		{DriverPostgres, "postgres://u:p@h:5432/d?sslmode=verify-full&sslrootcert=ca.pem", true},
		{DriverMySQL, "u:p@tcp(h:3306)/d", false},
		{DriverMySQL, "u:p@tcp(h:3306)/d?tls=skip-verify", true},
		{DriverMongo, "mongodb://u:p@h:27017/d", false},
		{DriverMongo, "mongodb+srv://u:p@cluster/d", true},
		{DriverRedis, "redis://:p@h:6379/0", false},
		{DriverRedis, "rediss://:p@h:6379/0", true},
	} {
		if got := AsksForTLS(tc.driver, tc.dsn); got != tc.want {
			t.Errorf("AsksForTLS(%s, %s) = %v, want %v", tc.driver, tc.dsn, got, tc.want)
		}
	}
}
