const origin = process.env.NEXA_DISPOSABLE_WEB_API_ORIGIN;

if (!origin || !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/u.test(origin) || !URL.canParse(origin)) {
  throw new Error('The disposable API proxy requires an explicit IPv4 loopback HTTP port.');
}

module.exports = { '/api/v1/**': { target: origin } };
