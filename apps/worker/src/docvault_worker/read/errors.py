"""Classified read-stage failures. Codes are the API's `failure.code` values; the app owns the copy."""


class ReadFailure(Exception):
    """A permanent problem with the file itself: retrying can't help (fail immediately, no retry)."""

    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code


PDF_ENCRYPTED = "PDF_ENCRYPTED"
FILE_CORRUPT = "FILE_CORRUPT"
UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE"
TOO_LARGE = "TOO_LARGE"
DOCX_INVALID = "DOCX_INVALID"
HASH_MISMATCH = "HASH_MISMATCH"
READ_FAILED = "READ_FAILED"  # transient errors that outlived every retry
