from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .contracts import CONTRACT_VERSION


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MapPosition(StrictModel):
    x: float
    z: float


class PoseValidity(StrictModel):
    valid: bool
    tracking_state: Literal["tracked", "limited", "lost", "uninitialized"] = Field(
        alias="trackingState"
    )
    reasons: list[str]


class SourceMetadata(StrictModel):
    id: str
    type: Literal["synthetic", "official", "computed", "user_provided"]
    label: str
    url: str | None = None
    synthetic: bool
    retrieved_at: str = Field(alias="retrievedAt")
    updated_at: str = Field(alias="updatedAt")
    notes: str | None = None


class CalibratedPosition(StrictModel):
    floor_id: str = Field(alias="floorId")
    map_position: MapPosition = Field(alias="mapPosition")
    units: Literal["meters"]
    frame: Literal["map"]
    calibration_id: str = Field(alias="calibrationId")
    validity: PoseValidity
    calibrated_at: str = Field(alias="calibratedAt")
    sources: list[SourceMetadata]


class ChatContext(StrictModel):
    conversation_id: str | None = Field(
        default=None,
        alias="conversationId",
        min_length=2,
        max_length=64,
        pattern=r"^[a-z0-9][a-z0-9._-]{1,63}$",
    )
    demo_flight_id: str | None = Field(
        default=None,
        alias="demoFlightId",
        min_length=2,
        max_length=32,
        pattern=r"^[A-Z0-9][A-Z0-9-]{1,31}$",
    )


class ChatRequest(StrictModel):
    contract_version: Literal["1.0.0"] = Field(alias="contractVersion")
    message: str = Field(min_length=1, max_length=1000)
    context: ChatContext | None = None
    calibrated_position: CalibratedPosition | None = Field(
        default=None,
        alias="calibratedPosition",
    )


class ConstraintResponse(StrictModel):
    contract_version: Literal["1.0.0"] = CONTRACT_VERSION
