"""Guaranteed administrative capacity inside the shared process controller.

Deterministic doubles only: no live database, no paid provider calls. Every
scenario exercises the real capacity primitives and asserts the actual
server-side invariants (reserved slot, global limits, absence of leaks).
"""

from __future__ import annotations

import asyncio

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.function import AgentInfo, FunctionModel

from app.ai.shared.budget import RunBudgetBase
from app.ai.shared.concurrency import (
    BAO_DOMAIN,
    UXO_DOMAIN,
    CapacityExceededError,
    ProviderCallGate,
    RunAdmission,
    capacity,
)
from app.ai.shared.model import CountingModel
from app.ai.shared.run_context import (
    ModelCallDiagnostics,
    reset_model_call_context,
    set_model_call_context,
)


async def _settle(turns: int = 10) -> None:
    """Give every ready task one turn without depending on wall-clock timing."""
    for _ in range(turns):
        await asyncio.sleep(0)


def test_bao_reserved_run_slot_stays_usable_while_uxo_is_saturated() -> None:
    async def scenario() -> None:
        runs = RunAdmission(
            max_active=4, max_waiting=1, wait_seconds=0.05, reserved_bao=1
        )
        assert runs.shared_capacity == 3
        assert runs.reserved_bao == 1
        holders = [await runs.acquire_lease(UXO_DOMAIN) for _ in range(3)]
        assert runs.active == 3

        # A storefront request already occupies the single waiting slot.
        waiter = asyncio.create_task(runs.acquire_lease(UXO_DOMAIN))
        await _settle()
        assert runs.waiting == 1

        # An administrator is admitted immediately from the reservation and never
        # queues behind the full storefront waiting list.
        permit = await runs.acquire_lease(BAO_DOMAIN)
        assert permit.reserved is True
        assert runs.active == 4
        assert runs.reserved_in_use == 1
        assert runs.domain[BAO_DOMAIN].active == 1
        assert runs.domain[BAO_DOMAIN].admitted == 1

        with pytest.raises(CapacityExceededError):
            await waiter
        # A second administrator cannot exceed the reservation while the shared
        # pool is still occupied.
        with pytest.raises(CapacityExceededError):
            await runs.acquire_lease(BAO_DOMAIN)

        for holder in holders:
            holder.release()
        permit.release()
        assert runs.active == 0
        assert runs.reserved_in_use == 0
        assert runs.waiting == 0
        assert runs.domain[BAO_DOMAIN].rejected >= 1

    asyncio.run(scenario())


def test_administrator_uses_shared_capacity_when_the_storefront_is_idle() -> None:
    async def scenario() -> None:
        runs = RunAdmission(
            max_active=4, max_waiting=0, wait_seconds=0.05, reserved_bao=1
        )
        # Shared capacity first: five administrative runs would exceed the total
        # limit of four, so the last one is refused.
        permits = [await runs.acquire_lease(BAO_DOMAIN) for _ in range(4)]
        assert runs.active == 4
        assert runs.reserved_in_use == 1
        assert sum(1 for item in permits if item.reserved) == 1
        with pytest.raises(CapacityExceededError):
            await runs.acquire_lease(BAO_DOMAIN)
        for item in permits:
            item.release()
        assert runs.active == 0
        assert runs.reserved_in_use == 0

    asyncio.run(scenario())


def test_provider_reservation_keeps_administrative_calls_possible() -> None:
    async def scenario() -> None:
        gate = ProviderCallGate(max_calls=4, wait_seconds=0.05, reserved_bao=1)
        assert gate.shared_capacity == 3
        assert gate.reserved_bao == 1
        shared = []
        for _ in range(3):
            manager = gate.slot(UXO_DOMAIN)
            await manager.__aenter__()
            shared.append(manager)
        assert gate.active == 3

        # Saturated storefront provider capacity refuses another storefront call.
        with pytest.raises(CapacityExceededError):
            async with gate.slot(UXO_DOMAIN):
                pass

        # The administrator still reaches the provider through the reservation.
        async with gate.slot(BAO_DOMAIN):
            assert gate.active == 4
            assert gate.reserved_in_use == 1
            assert gate.domain[BAO_DOMAIN].active == 1

        for manager in shared:
            await manager.__aexit__(None, None, None)
        assert gate.active == 0
        assert gate.reserved_in_use == 0

    asyncio.run(scenario())


def test_mixed_traffic_never_exceeds_configured_totals() -> None:
    async def scenario() -> None:
        runs = RunAdmission(
            max_active=5, max_waiting=8, wait_seconds=0.05, reserved_bao=1
        )
        peak = {"total": 0, "uxo": 0}

        async def request(domain: str) -> str:
            try:
                permit = await runs.acquire_lease(domain)
            except CapacityExceededError:
                return "rejected"
            try:
                peak["total"] = max(peak["total"], runs.active)
                peak["uxo"] = max(peak["uxo"], runs.domain[UXO_DOMAIN].active)
                await asyncio.sleep(0.002)
                return "accepted"
            finally:
                permit.release()

        outcomes = await asyncio.gather(
            *[request(UXO_DOMAIN) for _ in range(12)],
            *[request(BAO_DOMAIN) for _ in range(4)],
        )
        assert runs.active == 0
        assert runs.waiting == 0
        assert peak["total"] <= 5
        # The storefront alone can never occupy the reserved slot.
        assert peak["uxo"] <= 4
        assert outcomes.count("accepted") >= 4

    asyncio.run(scenario())


def test_single_slot_configuration_remains_functional_without_reservation() -> None:
    runs = RunAdmission(max_active=1, max_waiting=1, wait_seconds=0.05, reserved_bao=1)
    assert runs.reserved_bao == 0
    assert runs.shared_capacity == 1

    async def run_scenario() -> None:
        permit = await runs.acquire_lease(UXO_DOMAIN)
        assert permit.reserved is False
        with pytest.raises(CapacityExceededError):
            await runs.acquire_lease(BAO_DOMAIN)
        permit.release()
        bao = await runs.acquire_lease(BAO_DOMAIN)
        bao.release()
        assert runs.active == 0
        assert runs.reserved_in_use == 0

    asyncio.run(run_scenario())

    gate = ProviderCallGate(max_calls=1, wait_seconds=0.05, reserved_bao=1)
    assert gate.reserved_bao == 0
    assert gate.shared_capacity == 1

    async def gate_scenario() -> None:
        async with gate.slot(UXO_DOMAIN):
            with pytest.raises(CapacityExceededError):
                async with gate.slot(BAO_DOMAIN):
                    pass
        async with gate.slot(BAO_DOMAIN):
            pass
        assert gate.active == 0

    asyncio.run(gate_scenario())


def test_cancellation_while_waiting_or_right_after_admission_leaks_nothing() -> None:
    async def scenario() -> None:
        runs = RunAdmission(max_active=1, max_waiting=2, wait_seconds=5.0)
        holder = await runs.acquire_lease(UXO_DOMAIN)
        waiter = asyncio.create_task(runs.acquire_lease(UXO_DOMAIN))
        await _settle()
        assert runs.waiting == 1

        # The capacity is handed to the waiter and the cancellation arrives in
        # the same turn: the granted token must return to the pool.
        holder.release()
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter

        assert runs.active == 0
        assert runs.waiting == 0
        assert getattr(runs._semaphore, "_value", -1) == 1

        # Capacity is reusable and was not inflated by the cancelled admission.
        fresh = await runs.acquire_lease(UXO_DOMAIN)
        fresh.release()
        assert runs.active == 0
        assert getattr(runs._semaphore, "_value", -1) == 1

    asyncio.run(scenario())


def test_provider_gate_cancellation_returns_the_token() -> None:
    async def scenario() -> None:
        gate = ProviderCallGate(max_calls=1, wait_seconds=5.0, reserved_bao=0)
        ready = asyncio.Event()
        hold = asyncio.Event()

        async def holder() -> None:
            async with gate.slot(UXO_DOMAIN):
                ready.set()
                await hold.wait()

        holder_task = asyncio.create_task(holder())
        await ready.wait()
        waiter = asyncio.create_task(gate.slot(UXO_DOMAIN).__aenter__())
        await _settle()
        hold.set()
        waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiter
        await holder_task
        assert gate.active == 0
        async with gate.slot(BAO_DOMAIN):
            assert gate.active == 1
        assert gate.active == 0

    asyncio.run(scenario())


def test_counting_model_uses_the_domain_of_the_execution_context() -> None:
    def function(messages: list, info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[TextPart("ok")])

    model = CountingModel(FunctionModel(function))
    capacity.providers = ProviderCallGate(
        max_calls=2, wait_seconds=0.05, reserved_bao=1
    )

    async def scenario() -> None:
        async with capacity.providers.slot(UXO_DOMAIN):
            uxo_token = set_model_call_context(
                ModelCallDiagnostics(
                    run_id="r-uxo",
                    agent="orchestrator",
                    domain=UXO_DOMAIN,
                    budget=RunBudgetBase(timeout_seconds=60.0),
                )
            )
            try:
                with pytest.raises(CapacityExceededError):
                    await model.request([], None, ModelRequestParameters())
            finally:
                reset_model_call_context(uxo_token)

            bao_token = set_model_call_context(
                ModelCallDiagnostics(
                    run_id="r-bao",
                    agent="orchestrator",
                    domain=BAO_DOMAIN,
                    budget=RunBudgetBase(timeout_seconds=60.0),
                )
            )
            try:
                response = await model.request([], None, ModelRequestParameters())
                assert response is not None
                assert capacity.providers.domain[BAO_DOMAIN].active == 0
            finally:
                reset_model_call_context(bao_token)
        assert capacity.providers.active == 0

    try:
        asyncio.run(scenario())
    finally:
        capacity.reset()
