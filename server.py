"""외부 웹호스팅(Render / Railway 등) 배포용 서버 엔트리.
미니앱용 app.py의 모든 /api/* 백엔드 라우트를 그대로 쓰고,
루트('/')에서 index-with-videos.html과 사진·영상을 함께 서빙합니다.
"""
import os
from flask import send_from_directory
from app import app, init_db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

init_db()


@app.get("/")
def serve_home():
    target = "index-with-videos.html"
    if os.path.exists(os.path.join(BASE_DIR, target)):
        return send_from_directory(BASE_DIR, target)
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/<path:filename>")
def serve_static(filename):
    if filename.startswith("api/"):
        return ("Not Found", 404)
    full_path = os.path.abspath(os.path.join(BASE_DIR, filename))
    if not full_path.startswith(BASE_DIR):
        return ("Forbidden", 403)
    if os.path.isfile(full_path):
        rel_dir = os.path.dirname(filename)
        base_name = os.path.basename(filename)
        return send_from_directory(os.path.join(BASE_DIR, rel_dir), base_name)
    return ("Not Found", 404)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port)
