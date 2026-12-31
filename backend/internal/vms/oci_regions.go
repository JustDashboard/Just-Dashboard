package vms

import "slices"

// The public commercial regions in Oracle's Regions and Availability Domains
// table. OCIDs can use either a full region identifier or the older short key.
// https://docs.oracle.com/en-us/iaas/Content/General/Concepts/regions.htm
type ociRegion struct{ name, key, city string }

var ociCommercial = []ociRegion{
	{"ap-sydney-1", "syd", "Sydney, Australia"},
	{"ap-melbourne-1", "mel", "Melbourne, Australia"},
	{"sa-saopaulo-1", "gru", "São Paulo, Brazil"},
	{"sa-vinhedo-1", "vcp", "Vinhedo, Brazil"},
	{"ca-montreal-1", "yul", "Montréal, Canada"},
	{"ca-toronto-1", "yyz", "Toronto, Canada"},
	{"sa-santiago-1", "scl", "Santiago, Chile"},
	{"sa-valparaiso-1", "vap", "Valparaíso, Chile"},
	{"sa-bogota-1", "bog", "Bogotá, Colombia"},
	{"eu-paris-1", "cdg", "Paris, France"},
	{"eu-marseille-1", "mrs", "Marseille, France"},
	{"eu-frankfurt-1", "fra", "Frankfurt, Germany"},
	{"ap-hyderabad-1", "hyd", "Hyderabad, India"},
	{"ap-mumbai-1", "bom", "Mumbai, India"},
	{"ap-batam-1", "hsg", "Batam, Indonesia"},
	{"il-jerusalem-1", "mtz", "Jerusalem, Israel"},
	{"eu-milan-1", "lin", "Milan, Italy"},
	{"eu-turin-1", "nrq", "Turin, Italy"},
	{"ap-osaka-1", "kix", "Osaka, Japan"},
	{"ap-tokyo-1", "nrt", "Tokyo, Japan"},
	{"ap-kulai-2", "jbp", "Kulai, Malaysia"},
	{"mx-queretaro-1", "qro", "Querétaro, Mexico"},
	{"mx-monterrey-1", "mty", "Monterrey, Mexico"},
	{"af-casablanca-1", "lej", "Casablanca, Morocco"},
	{"eu-amsterdam-1", "ams", "Amsterdam, Netherlands"},
	{"me-riyadh-1", "ruh", "Riyadh, Saudi Arabia"},
	{"me-jeddah-1", "jed", "Jeddah, Saudi Arabia"},
	{"eu-jovanovac-1", "beg", "Jovanovac, Serbia"},
	{"ap-singapore-1", "sin", "Singapore"},
	{"ap-singapore-2", "xsp", "Singapore West"},
	{"af-johannesburg-1", "jnb", "Johannesburg, South Africa"},
	{"ap-seoul-1", "icn", "Seoul, South Korea"},
	{"ap-chuncheon-1", "yny", "Chuncheon, South Korea"},
	{"eu-madrid-1", "mad", "Madrid, Spain"},
	{"eu-madrid-3", "orf", "Madrid 3, Spain"},
	{"eu-stockholm-1", "arn", "Stockholm, Sweden"},
	{"eu-zurich-1", "zrh", "Zurich, Switzerland"},
	{"me-abudhabi-1", "auh", "Abu Dhabi, UAE"},
	{"me-dubai-1", "dxb", "Dubai, UAE"},
	{"uk-london-1", "lhr", "London, UK"},
	{"uk-cardiff-1", "cwl", "Newport, UK"},
	{"us-ashburn-1", "iad", "Ashburn, US"},
	{"us-chicago-1", "ord", "Chicago, US"},
	{"us-phoenix-1", "phx", "Phoenix, US"},
	{"us-sanjose-1", "sjc", "San Jose, US"},
}

var ociRegions = func() []CloudOption {
	var out []CloudOption
	for _, region := range ociCommercial {
		out = append(out, CloudOption{Value: region.name, Label: region.city + " · " + region.name})
	}
	return out
}()

func ociLookup(region string) ociRegion {
	if i := slices.IndexFunc(ociCommercial, func(r ociRegion) bool { return r.name == region }); i >= 0 {
		return ociCommercial[i]
	}
	return ociRegion{}
}

func (r ociRegion) realm() string {
	if r.name == "eu-jovanovac-1" {
		return "oc20"
	}
	return "oc1"
}

func (r ociRegion) domain() string {
	if r.realm() == "oc20" {
		return "oraclecloud20.com"
	}
	return "oraclecloud.com"
}

func ociHost(region string) string {
	if r := ociLookup(region); r.name != "" {
		return "iaas." + r.name + "." + r.domain()
	}
	return ""
}

func ociIdentityHost(region string) string {
	if r := ociLookup(region); r.name != "" {
		return "identity." + r.name + ".oci." + r.domain()
	}
	return ""
}
