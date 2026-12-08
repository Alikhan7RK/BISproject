from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from chat.models import Message


class ChatTests(TestCase):
    """Access rules: only a user and THEIR nutritionist may chat; everyone else gets 404."""

    @classmethod
    def setUpTestData(cls):
        call_command("seed_demo", verbosity=0)  # demo <-> nutri chat, last message unread for demo
        cls.demo = User.objects.get(username="demo")
        cls.nutri = User.objects.get(username="nutri")
        cls.other_nutri = User.objects.create_user("nutri2", password="x", role=User.Role.NUTRITIONIST)
        cls.loner = User.objects.create_user("loner", password="x")  # no nutritionist
        cls.other_client = User.objects.create_user("other", password="x", nutritionist=cls.other_nutri)

    def as_user(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def url(self, other):
        return f"/api/chat/{other.id}/messages/"

    def test_requires_login(self):
        self.assertEqual(APIClient().get("/api/chat/threads/").status_code, 401)
        self.assertEqual(APIClient().get("/api/chat/unread_count/").status_code, 401)

    def test_user_has_one_thread_with_their_nutritionist(self):
        res = self.as_user(self.demo).get("/api/chat/threads/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual([t["user"]["id"] for t in res.data], [self.nutri.id])
        self.assertEqual(res.data[0]["unread"], 1)
        self.assertFalse(res.data[0]["last_message"]["is_mine"])

    def test_nutritionist_threads_are_their_clients_only(self):
        res = self.as_user(self.nutri).get("/api/chat/threads/")
        ids = [t["user"]["id"] for t in res.data]
        self.assertIn(self.demo.id, ids)
        self.assertNotIn(self.other_client.id, ids)

    def test_user_without_nutritionist_has_no_threads(self):
        self.assertEqual(self.as_user(self.loner).get("/api/chat/threads/").data, [])

    def test_opening_the_chat_marks_incoming_as_read(self):
        client = self.as_user(self.demo)
        self.assertEqual(client.get("/api/chat/unread_count/").data["count"], 1)
        res = client.get(self.url(self.nutri))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 5)
        self.assertEqual(client.get("/api/chat/unread_count/").data["count"], 0)
        # demo's own messages to nutri are not touched by demo reading
        self.assertTrue(Message.objects.filter(sender=self.demo).exists())

    def test_send_and_partner_sees_it_unread(self):
        res = self.as_user(self.demo).post(self.url(self.nutri), {"text": "  Thank you!  "}, format="json")
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data["text"], "Thank you!")
        self.assertTrue(res.data["is_mine"])
        self.assertEqual(self.as_user(self.nutri).get("/api/chat/unread_count/").data["count"], 1)

    def test_after_returns_only_newer_messages(self):
        client = self.as_user(self.nutri)
        last_id = client.get(self.url(self.demo)).data[-1]["id"]
        self.assertEqual(client.get(self.url(self.demo), {"after": last_id}).data, [])
        client.post(self.url(self.demo), {"text": "New one"}, format="json")
        newer = client.get(self.url(self.demo), {"after": last_id}).data
        self.assertEqual([m["text"] for m in newer], ["New one"])
        self.assertEqual(client.get(self.url(self.demo), {"after": "abc"}).status_code, 400)

    def test_text_validation(self):
        client = self.as_user(self.demo)
        self.assertEqual(client.post(self.url(self.nutri), {"text": "   "}, format="json").status_code, 400)
        self.assertEqual(client.post(self.url(self.nutri), {"text": "a" * 1001}, format="json").status_code, 400)
        self.assertEqual(client.post(self.url(self.nutri), {"text": "a" * 1000}, format="json").status_code, 201)

    def test_strangers_get_404(self):
        cases = [
            (self.demo, self.other_nutri),   # user -> a nutritionist who is not theirs
            (self.demo, self.other_client),  # user -> another user
            (self.loner, self.nutri),        # user without a nutritionist
            (self.nutri, self.other_client), # nutritionist -> someone else's client
            (self.nutri, self.other_nutri),  # nutritionist -> another nutritionist
            (self.other_nutri, self.demo),   # nutritionist -> someone else's client
        ]
        for me, other in cases:
            with self.subTest(me=me.username, other=other.username):
                client = self.as_user(me)
                self.assertEqual(client.get(self.url(other)).status_code, 404)
                self.assertEqual(client.post(self.url(other), {"text": "hi"}, format="json").status_code, 404)
        self.assertEqual(self.as_user(self.demo).get("/api/chat/99999/messages/").status_code, 404)
        # a stranger's GET must not mark demo's messages as read
        self.assertEqual(self.as_user(self.demo).get("/api/chat/unread_count/").data["count"], 1)

    def test_old_nutritionist_messages_are_not_counted_after_switching(self):
        self.demo.nutritionist = self.other_nutri
        self.demo.save()
        client = self.as_user(self.demo)
        self.assertEqual(client.get("/api/chat/unread_count/").data["count"], 0)
        self.assertEqual(client.get(self.url(self.nutri)).status_code, 404)
        self.assertEqual([t["user"]["id"] for t in client.get("/api/chat/threads/").data], [self.other_nutri.id])
