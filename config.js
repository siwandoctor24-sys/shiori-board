// 栞(Shiori) board — Firebase 웹 설정 (자리표시자)
// 이 값들은 공개돼도 되는 웹 설정값이다(Firebase 공식 안내). 비밀값(서비스 계정 키·토큰·암호)은 절대 넣지 않는다.
// 시오리가 1단계 A의 '웹 앱 등록' 화면 값으로 채운다. 채운 뒤 index.html 의 CSP 안 자리표시자(PROJECT_ID·DB_NAME)도 같이 바꾼다.
export const firebaseConfig = {
  apiKey: "AIzaSyCAOnihCIIyCTmnX1ftGnlavCdLoE_pp3E",
  authDomain: "shiori-board.firebaseapp.com",
  // 싱가포르(asia-southeast1)는 지역 주소를 꼭 넣어야 한다. DB 만든 뒤 실제 주소로 확인.
  databaseURL: "https://shiori-board-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "shiori-board",
  appId: "1:1052505613779:web:b047e6d069b8a3d32afb26",
};
