# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0
"""Tests for GET /api/fhir/patient/<id>/explore (the "View FHIR record in HealthLake" modal)."""
import json

import pytest

import server

PATIENT_ID = "46383dd73c1d282831d3e7c9101d4901497c32345d4e2fcc657c2eaf9d03830d"


class FakeResponse:
    def __init__(self, status_code=200, body=None, reason="OK", headers=None):
        self.status_code = status_code
        self._body = body if body is not None else {}
        self.reason = reason
        self.headers = headers or {"x-amzn-RequestId": "req-123"}
        self.text = json.dumps(self._body)

    def json(self):
        return self._body


@pytest.fixture
def client():
    server.app.config["TESTING"] = True
    return server.app.test_client()


@pytest.fixture
def healthlake(monkeypatch):
    """Records the path passed to _healthlake_request and returns a canned response."""
    calls = []
    state = {"response": FakeResponse(body={"resourceType": "Patient", "id": PATIENT_ID})}

    def fake_request(path_and_query, method="GET", body=None, timeout=15):
        calls.append((method, path_and_query))
        return state["response"]

    monkeypatch.setattr(server, "_healthlake_request", fake_request)
    state["calls"] = calls
    return state


def test_patient_is_read_by_id(client, healthlake):
    resp = client.get(f"/api/fhir/patient/{PATIENT_ID}/explore?type=Patient")
    data = resp.get_json()

    assert resp.status_code == 200
    assert healthlake["calls"] == [("GET", f"Patient/{PATIENT_ID}")]
    assert data["success"] is True
    assert data["status"] == 200
    assert data["requestId"] == "req-123"
    assert data["request"]["method"] == "GET"
    assert data["request"]["url"].endswith(f"/r4/Patient/{PATIENT_ID}")
    # Raw HealthLake text, passed through so key order is preserved
    assert data["body"] == json.dumps({"resourceType": "Patient", "id": PATIENT_ID})
    assert isinstance(data["durationMs"], int)


def test_type_defaults_to_patient(client, healthlake):
    client.get(f"/api/fhir/patient/{PATIENT_ID}/explore")
    assert healthlake["calls"] == [("GET", f"Patient/{PATIENT_ID}")]


@pytest.mark.parametrize("resource_type", sorted(server.FHIR_EXPLORER_SEARCH))
def test_other_types_are_patient_scoped_searches(client, healthlake, resource_type):
    healthlake["response"] = FakeResponse(body={"resourceType": "Bundle", "type": "searchset", "total": 0})
    resp = client.get(f"/api/fhir/patient/{PATIENT_ID}/explore?type={resource_type}")

    assert resp.status_code == 200
    assert healthlake["calls"] == [
        ("GET", f"{resource_type}?patient={PATIENT_ID}&_count=100&_total=accurate")
    ]
    assert json.loads(resp.get_json()["body"])["resourceType"] == "Bundle"


def test_healthlake_error_status_is_passed_through(client, healthlake):
    outcome = {"resourceType": "OperationOutcome", "issue": [{"severity": "error", "code": "not-found"}]}
    healthlake["response"] = FakeResponse(status_code=404, body=outcome, reason="Not Found")
    resp = client.get(f"/api/fhir/patient/{PATIENT_ID}/explore?type=Patient")
    data = resp.get_json()

    assert resp.status_code == 200  # the explorer call itself worked
    assert data["status"] == 404
    assert data["statusText"] == "Not Found"
    assert json.loads(data["body"]) == outcome


@pytest.mark.parametrize("resource_type", ["AllergyIntolerance", "Patient/../Observation", "", "patient"])
def test_rejects_unlisted_resource_types(client, healthlake, resource_type):
    resp = client.get(f"/api/fhir/patient/{PATIENT_ID}/explore", query_string={"type": resource_type})
    assert resp.status_code == 400
    assert healthlake["calls"] == []


@pytest.mark.parametrize("bad_id", ["abc$def", "abc;def", "abc def"])
def test_rejects_invalid_patient_ids(client, healthlake, bad_id):
    resp = client.get(f"/api/fhir/patient/{bad_id}/explore?type=Patient")
    assert resp.status_code == 400
    assert healthlake["calls"] == []


def test_demo_mode_never_calls_healthlake(client, healthlake):
    resp = client.get(
        f"/api/fhir/patient/{PATIENT_ID}/explore?type=Patient",
        headers={"X-Demo-Mode": "true"},
    )
    data = resp.get_json()

    assert data["success"] is False
    assert data["demo"] is True
    assert healthlake["calls"] == []


def test_body_key_order_is_preserved(client, healthlake):
    raw = '{"resourceType":"Patient","id":"x","birthDate":"1985-11-22"}'
    healthlake["response"] = FakeResponse(body={})
    healthlake["response"].text = raw
    data = client.get(f"/api/fhir/patient/{PATIENT_ID}/explore?type=Patient").get_json()
    assert data["body"] == raw
