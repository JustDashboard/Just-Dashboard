package vms

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
)

type awsDriver struct{}

// Commercial partition only. Never use an arbitrary region label or an
// endpoint supplied by the caller to construct a destination for credentials.
// https://docs.aws.amazon.com/general/latest/gr/ec2-service.html
var awsRegions = []CloudOption{
	{"us-east-1", "US East (N. Virginia)"},
	{"us-east-2", "US East (Ohio)"},
	{"us-west-1", "US West (N. California)"},
	{"us-west-2", "US West (Oregon)"},
	{"af-south-1", "Africa (Cape Town)"},
	{"ap-east-1", "Asia Pacific (Hong Kong)"},
	{"ap-east-2", "Asia Pacific (Taipei)"},
	{"ap-northeast-1", "Asia Pacific (Tokyo)"},
	{"ap-northeast-2", "Asia Pacific (Seoul)"},
	{"ap-northeast-3", "Asia Pacific (Osaka)"},
	{"ap-south-1", "Asia Pacific (Mumbai)"},
	{"ap-south-2", "Asia Pacific (Hyderabad)"},
	{"ap-southeast-1", "Asia Pacific (Singapore)"},
	{"ap-southeast-2", "Asia Pacific (Sydney)"},
	{"ap-southeast-3", "Asia Pacific (Jakarta)"},
	{"ap-southeast-4", "Asia Pacific (Melbourne)"},
	{"ap-southeast-5", "Asia Pacific (Malaysia)"},
	{"ap-southeast-6", "Asia Pacific (New Zealand)"},
	{"ap-southeast-7", "Asia Pacific (Thailand)"},
	{"ca-central-1", "Canada (Central)"},
	{"ca-west-1", "Canada West (Calgary)"},
	{"eu-central-1", "Europe (Frankfurt)"},
	{"eu-central-2", "Europe (Zurich)"},
	{"eu-north-1", "Europe (Stockholm)"},
	{"eu-south-1", "Europe (Milan)"},
	{"eu-south-2", "Europe (Spain)"},
	{"eu-west-1", "Europe (Ireland)"},
	{"eu-west-2", "Europe (London)"},
	{"eu-west-3", "Europe (Paris)"},
	{"il-central-1", "Israel (Tel Aviv)"},
	{"me-central-1", "Middle East (UAE)"},
	{"me-south-1", "Middle East (Bahrain)"},
	{"mx-central-1", "Mexico (Central)"},
	{"sa-east-1", "South America (São Paulo)"},
}

func (awsDriver) info() Provider {
	regions := slices.Clone(awsRegions)
	for i := range regions {
		regions[i].Label += " · " + regions[i].Value
	}
	return Provider{
		ID: "aws", Name: "AWS EC2", Tool: "API", Scope: "One AWS Region", Cloud: true, Create: "cloud",
		SetupURL: "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
		Fields: []CloudField{
			{Key: "region", Label: "AWS Region", Options: regions},
			{Key: "accessKeyId", Label: "Access key ID", Secret: true, Help: "Prefer temporary credentials. Inventory needs ec2:DescribeInstances. Stopping requires ec2:DescribeInstanceTypes to check for local storage. IPv6 SSH needs ec2:DescribeSubnets. Other actions may need additional EC2 permissions."},
			{Key: "secretAccessKey", Label: "Secret access key", Secret: true},
			{Key: "sessionToken", Label: "Session token", Secret: true, Optional: true, Help: "Required for temporary credentials. Reconnect when they expire."},
		},
	}
}

var (
	awsAccessKey = regexp.MustCompile(`^(AKIA|ASIA)[A-Z0-9]{12,124}$`)
	awsSecretKey = regexp.MustCompile(`^[a-zA-Z0-9/+=]{40}$`)
	awsToken     = regexp.MustCompile(`^[!-~]+$`)
)

func (awsDriver) validate(creds CloudCredentials) error {
	if !slices.ContainsFunc(awsRegions, func(r CloudOption) bool { return r.Value == creds["region"] }) ||
		!awsAccessKey.MatchString(creds["accessKeyId"]) || !awsSecretKey.MatchString(creds["secretAccessKey"]) {
		return errInvalid
	}
	token := creds["sessionToken"]
	if strings.HasPrefix(creds["accessKeyId"], "ASIA") && token == "" {
		return fail("Enter the session token issued with the temporary AWS credentials.")
	}
	if token != "" && (len(token) > 16384 || !awsToken.MatchString(token)) {
		return errInvalid
	}
	return nil
}

// EC2's Query API returns XML even for signed form POSTs. A missing set
// must not look like an empty page, especially during connection checks.
type awsSet[T any] struct {
	Items []T `xml:"item"`
}

// encoding/xml would otherwise silently keep the last of two conflicting
// IDs. An absent or repeated field cannot establish resource identity.
type awsValues []string

func (v awsValues) only() string {
	if len(v) != 1 {
		return ""
	}
	return v[0]
}

type awsResponse struct {
	awsSnapshot  // CreateSnapshot returns the snapshot at the top level.
	XMLName      xml.Name
	NextToken    string                    `xml:"-"`
	Tokens       []string                  `xml:"nextToken"`
	Reservations *awsSet[awsReservation]   `xml:"reservationSet"`
	Types        *awsSet[awsInstanceType]  `xml:"instanceTypeSet"`
	Offerings    *awsSet[awsOffering]      `xml:"instanceTypeOfferingSet"`
	Snapshots    *awsSet[awsSnapshot]      `xml:"snapshotSet"`
	Returns      awsValues                 `xml:"return"`
	Volumes      []awsVolume               `xml:"volumeSet>item"`
	Images       []awsImage                `xml:"imagesSet>item"`
	Keys         []awsKey                  `xml:"keySet>item"`
	Subnets      *awsSet[awsSubnet]        `xml:"subnetSet"`
	Groups       *awsSet[awsSecurityGroup] `xml:"securityGroupInfo"`
	Instances    []struct {
		IDs awsValues `xml:"instanceId"`
	} `xml:"instancesSet>item"`
}

func (p awsResponse) confirmed() bool {
	return p.NextToken == "" && p.Returns.only() == "true"
}

func (p awsResponse) confirmedID() string {
	if p.NextToken != "" || len(p.Instances) != 1 {
		return ""
	}
	return p.Instances[0].IDs.only()
}

func awsQuery(ctx context.Context, c cloudClient, action string, params url.Values) (awsResponse, error) {
	var result awsResponse
	if ctx.Err() != nil {
		return result, errTimeout
	}
	if err := (awsDriver{}).validate(c.credentials); err != nil {
		return result, err
	}
	region := c.credentials["region"]
	endpoint := "https://ec2." + region + ".amazonaws.com/"
	params.Set("Action", action)
	params.Set("Version", "2016-11-15")
	body := []byte(params.Encode())
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return result, errInvalid
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")
	// Pass credentials explicitly so an absent token can never fall back to
	// the server's environment, credentials file or instance profile.
	creds := aws.Credentials{
		AccessKeyID: c.credentials["accessKeyId"], SecretAccessKey: c.credentials["secretAccessKey"],
		SessionToken: c.credentials["sessionToken"],
	}
	hash := sha256.Sum256(body)
	if err := v4.NewSigner().SignHTTP(ctx, creds, req, hex.EncodeToString(hash[:]), "ec2", region, time.Now()); err != nil {
		return result, errInvalid
	}
	raw, err := c.send(ctx, req.Method, endpoint, req.Header, body)
	if err != nil {
		return result, err
	}
	decoder := xml.NewDecoder(bytes.NewReader(raw))
	if decoder.Decode(&result) != nil || result.XMLName.Local != action+"Response" ||
		len(bytes.TrimSpace(raw[decoder.InputOffset():])) != 0 || len(result.Tokens) > 1 {
		return awsResponse{}, fail("EC2 returned an unreadable response. Refresh before retrying.")
	}
	if len(result.Tokens) == 1 {
		result.NextToken = result.Tokens[0]
	}
	return result, nil
}

// Tokens are opaque form values. Never follow provider links or return a
// partial inventory, even for a cycle through otherwise valid empty pages.
func awsPages[T any](ctx context.Context, c cloudClient, action string, params url.Values, pick func(awsResponse) *awsSet[T]) ([]T, error) {
	const maxPages, maxItems = 20, 2000
	params.Set("MaxResults", "100")
	seen := make(map[string]bool)
	var all []T
	for range maxPages {
		page, err := awsQuery(ctx, c, action, params)
		if err != nil {
			return nil, err
		}
		set := pick(page)
		if set == nil || seen[page.NextToken] || len(page.NextToken) > 16384 {
			return nil, fail("EC2 returned an incomplete list. Refresh to try again.")
		}
		if len(all)+len(set.Items) > maxItems {
			break
		}
		all = append(all, set.Items...)
		if page.NextToken == "" {
			return all, nil
		}
		seen[page.NextToken] = true
		params.Set("NextToken", page.NextToken)
	}
	return nil, fail("The EC2 list exceeds the dashboard limit of 2,000 entries or 20 pages.")
}
