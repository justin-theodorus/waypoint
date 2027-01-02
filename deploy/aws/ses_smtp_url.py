"""Turns a new access key, as `aws iam create-access-key` prints it, into an address for SMTP.

SES takes no secret key as a password but one derived from it:
https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html
"""

import base64
import hashlib
import hmac
import json
import sys
from urllib.parse import quote

# Fixed by AWS, like the order in which they are signed.
DATE, SERVICE, TERMINAL, MESSAGE = "11111111", "ses", "aws4_request", "SendRawEmail"
VERSION = b"\x04"


def smtp_password(secret_key: str, region: str) -> str:
    signature = f"AWS4{secret_key}".encode()
    for each in (DATE, region, SERVICE, TERMINAL, MESSAGE):
        signature = hmac.new(signature, each.encode(), hashlib.sha256).digest()
    return base64.b64encode(VERSION + signature).decode()


def smtp_url(created_key: str, region: str) -> str:
    key = json.loads(created_key)["AccessKey"]
    password = quote(smtp_password(key["SecretAccessKey"], region), safe="")
    return f"smtps://{key['AccessKeyId']}:{password}@email-smtp.{region}.amazonaws.com:465"


if __name__ == "__main__":
    print(smtp_url(sys.stdin.read(), sys.argv[1]))
