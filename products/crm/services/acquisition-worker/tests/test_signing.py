import hashlib
import hmac
import unittest

from acquisition_worker.signing import signature


class SigningTest(unittest.TestCase):
    def test_signature_covers_timestamp_and_exact_body(self) -> None:
        secret = "s" * 32
        timestamp = "1784635200"
        body = b'{"workerId":"worker-1"}'
        expected = hmac.new(
            secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256
        ).hexdigest()
        self.assertEqual(signature(secret, timestamp, body), expected)


if __name__ == "__main__":
    unittest.main()
