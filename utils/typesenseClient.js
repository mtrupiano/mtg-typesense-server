import typesense from "typesense";

export default function makeClient() {
  return new typesense.Client({
    nodes: [
      {
        host: process.env.TYPESENSE_URL,
        port: "8108",
        protocol: "http",
      },
    ],
    apiKey: process.env.TYPESENSE_API_KEY,
    connectionTimeoutSeconds: 3,
  });
}
