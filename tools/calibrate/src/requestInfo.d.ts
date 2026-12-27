// The pipeline's Http port names `RequestInfo`, a Workers global. Node's types lack it, so the
// calibrate project gives it the same meaning here to type-check that port.
type RequestInfo = Parameters<typeof fetch>[0];
