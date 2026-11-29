#!/usr/bin/env bash
# A disposable S3-compatible store (SeaweedFS) for the file store's S3 tests (lib/files/store.test.ts).
#   scripts/test-s3.sh        start (or restart) it, print the LIBRARY_TEST_S3_* to export
#   scripts/test-s3.sh down   remove it
# Bound to 127.0.0.1, its data on tmpfs, with one identity, so every request's signature is checked:
#   LIBRARY_TEST_S3_NAME  (default library-test-s3)
#   LIBRARY_TEST_S3_PORT  (default 54470)
set -euo pipefail
NAME="${LIBRARY_TEST_S3_NAME:-library-test-s3}"
PORT="${LIBRARY_TEST_S3_PORT:-54470}"
IMAGE="chrislusf/seaweedfs:3.97"
KEY=library-test
SECRET=library-test-secret-0123456789

remove() {
  if docker container inspect "$NAME" >/dev/null 2>&1; then docker rm -f -v "$NAME"; fi
}

if [[ "${1:-}" == "down" ]]; then
  remove
  exit 0
fi

remove
config="{\"identities\":[{\"name\":\"test\",\"credentials\":[{\"accessKey\":\"$KEY\",\"secretKey\":\"$SECRET\"}],\"actions\":[\"Admin\",\"Read\",\"Write\",\"List\",\"Tagging\"]}]}"
docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:8333" --tmpfs /data:rw,size=256m -e S3_CONFIG="$config" \
  --entrypoint sh "$IMAGE" -c 'printf "%s" "$S3_CONFIG" > /tmp/s3.json && exec weed server -dir=/data -s3 -s3.port=8333 -s3.config=/tmp/s3.json -volume.max=200 -master.volumeSizeLimitMB=8' >/dev/null
until curl -s -o /dev/null "http://127.0.0.1:${PORT}/"; do sleep 0.5; done
echo "LIBRARY_TEST_S3_ENDPOINT=http://127.0.0.1:${PORT}"
echo "LIBRARY_TEST_S3_ACCESS_KEY_ID=$KEY"
echo "LIBRARY_TEST_S3_SECRET_ACCESS_KEY=$SECRET"
