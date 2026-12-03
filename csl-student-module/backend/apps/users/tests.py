from django.test import TestCase
from django.contrib.auth import get_user_model

User = get_user_model()


class UserModelTests(TestCase):
    def test_create_superuser_assigns_admin_and_active_status(self):
        admin = User.objects.create_superuser(
            username="admin_csl",
            email="admin_csl@example.com",
            password="StrongAdminPassword123!",
        )
        self.assertEqual(admin.role, User.Role.ADMIN)
        self.assertEqual(admin.status, User.AccountStatus.ACTIVE)
        self.assertTrue(admin.is_staff)
        self.assertTrue(admin.is_superuser)
        self.assertTrue(admin.check_password("StrongAdminPassword123!"))

    def test_create_student_defaults_pending(self):
        user = User.objects.create_user(
            username="basic_user",
            email="basic_user@example.com",
            password="StrongUserPassword123!",
        )
        self.assertEqual(user.role, User.Role.STUDENT)
        self.assertEqual(user.status, User.AccountStatus.PENDING)
        self.assertFalse(user.is_staff)
