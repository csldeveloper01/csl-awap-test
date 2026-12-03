from django.test import TestCase
from django.contrib.auth import get_user_model
from rest_framework.test import APIClient
from rest_framework import status

User = get_user_model()


class AdminAuthAPITests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_user(
            username="admin_auth",
            email="admin_auth@csl.edu",
            password="AdminPassword123!",
            role=User.Role.ADMIN,
            status=User.AccountStatus.ACTIVE,
            is_staff=True,
            is_superuser=True,
        )
        self.pending_user = User.objects.create_user(
            username="pending_auth",
            email="pending_auth@csl.edu",
            password="PendingPassword123!",
            role=User.Role.STUDENT,
            status=User.AccountStatus.PENDING,
        )

    def test_admin_login_me_and_logout_lifecycle(self):
        res = self.client.post(
            "/api/auth/login/",
            {"email": "admin_auth@csl.edu", "password": "AdminPassword123!"},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn("session_key", res.json())
        self.assertEqual(res.json()["user"]["role"], User.Role.ADMIN)

        me_res = self.client.get("/api/auth/me/")
        self.assertEqual(me_res.status_code, status.HTTP_200_OK)
        self.assertEqual(me_res.json()["email"], "admin_auth@csl.edu")

        logout_res = self.client.post("/api/auth/logout/")
        self.assertEqual(logout_res.status_code, status.HTTP_200_OK)

        me_after = self.client.get("/api/auth/me/")
        self.assertIn(me_after.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

    def test_invalid_credentials_rejected(self):
        res = self.client.post(
            "/api/auth/login/",
            {"email": "admin_auth@csl.edu", "password": "WrongPassword!"},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_pending_non_admin_blocked(self):
        res = self.client.post(
            "/api/auth/login/",
            {"email": "pending_auth@csl.edu", "password": "PendingPassword123!"},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(res.json()["error"], "pending")
