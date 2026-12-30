"""configuration for the plyrfm client."""

from __future__ import annotations

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """plyrfm configuration, read from the environment (or a local .env).

    PLYR_API_URL       the plyr.fm appview (default https://api.plyr.fm)
    PLYR_HANDLE        your handle or DID, for anything that writes
    PLYR_APP_PASSWORD  an app password from your PDS, for anything that writes
    PLYR_PDS_URL       your PDS, when it can't be found from your handle
    """

    model_config = SettingsConfigDict(
        env_prefix="PLYR_",
        env_file=".env",
        extra="ignore",
    )

    api_url: str = Field(default="https://api.plyr.fm")
    handle: str | None = Field(default=None)
    app_password: SecretStr | None = Field(default=None)
    pds_url: str | None = Field(default=None)
    plc_url: str = Field(default="https://plc.directory")
    uploads_url: str = Field(default="https://jams.next.plyr.fm")
    web_url: str = Field(default="https://plyr.fm")
