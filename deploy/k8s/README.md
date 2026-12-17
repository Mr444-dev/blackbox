# Run the two Blackbox services on Kubernetes

The [Compose environment](../../README.md#run-locally) is the shortest path to a working example. This Kustomize base deploys the application tier into the **blackbox** namespace. It expects existing PostgreSQL and Kafka services. Use a disposable namespace in a development cluster for the first rollout. The CPU autoscaler needs a metrics provider.

```mermaid
flowchart LR
  Client --> Service --> API
  API -->|Order, inventory and Outbox| DB[(PostgreSQL)]
  DB -->|Short lease| Worker
  Worker -->|Publish| Kafka
  Kafka -->|Deliver| Worker
  Worker -->|Inbox and projection| DB
  Worker -->|Fence acknowledgement by lease ID| DB
```

## Prepare a release

1. Build both Dockerfiles from the repository root. Tag both with the same revision. Push to a registry the cluster can read, or load the images into the nodes of a local cluster. Set the two image references in a copy of the base to those exact tags or digests. The bundled tags are local examples.
2. Provision the topics `blackbox.workflow.events` and `blackbox.resource.events`. Set `Kafka__BootstrapServers` in the ConfigMap. The current client expects a trusted network with a plaintext broker. A cluster requiring SASL or TLS needs additional producer and consumer configuration.
3. Create the namespace first and provision the Secret `blackbox-runtime` there through the cluster secret manager. Both pods require the key `connection-string`. Only the API reads `api-key`, at least 32 UTF8 bytes. Keep values outside version control.
4. Back up persistent data. API startup applies EF migrations. A previous EnsureCreated deployment requires [schema adoption](../../README.md#run-locally). Production starts without the Development sample inventory. Provision stock before demonstrating a reservation.

```sh
# From the repository root
docker build -f src/Blackbox.Api/Dockerfile -t blackbox-api:1.0.0 .
docker build -f src/Blackbox.Worker/Dockerfile -t blackbox-worker:1.0.0 .
kubectl kustomize deploy/k8s
kubectl config current-context
kubectl create namespace blackbox --dry-run=client -o yaml | kubectl apply -f -
# Provision the Secret and dependencies before continuing
kubectl apply --dry-run=server -k deploy/k8s
kubectl diff -k deploy/k8s
# Review the diff. Exit code 1 means differences were found.
kubectl apply -k deploy/k8s
kubectl -n blackbox rollout status deployment/blackbox-api --timeout=240s
kubectl -n blackbox rollout status deployment/blackbox-worker --timeout=240s
kubectl -n blackbox port-forward service/blackbox-api-service 8080:80
```

The base includes both service accounts. Istio and Cilium policies are optional examples. Review mesh hosts, credentials and policy scope before enabling them. Pods have a read only root filesystem, a temporary volume and no service account token. Restart the workloads after changing configuration injected through environment variables.

## Decide whether to proceed

| Observation | Interpretation and next action |
| --- | --- |
| Startup fails | Review API logs for connectivity, missing Secret keys and migration failures. The startup probe allows up to three minutes. |
| /health succeeds but /health/ready fails | The process is responding. Inspect PostgreSQL connectivity before directing requests to it. |
| Worker rolls out | Process availability alone says little about delivery. Compare two [receipt snapshots](../../docs/delivery-inspector.md) for a known order. Inspect quarantines and leases before retrying. |
| Kafka is unavailable | A broker failure schedules another attempt after 2, 4, 8 or 16 seconds. Five recorded failures quarantine that row. A cancellation can instead leave a 60 second lease. |
| Rollback is necessary | Confirm the previous application supports the migrated schema. Reapply the previous image pair and ConfigMap. Reconcile outstanding leases and receipts before restoring traffic. A Deployment rollback cannot revert data. |

The manifests can be rendered offline. No live cluster result or recovery time is claimed.
