pipeline {
    agent any

    options {
        disableConcurrentBuilds()
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Check Docker') {
            steps {
                sh 'docker --version'
                sh 'docker-compose version'
            }
        }

        stage('Prepare Environment') {
            steps {
                withCredentials([
                    string(credentialsId: 'fikar-mysql-root-password', variable: 'MYSQL_ROOT_PASSWORD'),
                    string(credentialsId: 'fikar-mysql-password', variable: 'MYSQL_PASSWORD'),
                    string(credentialsId: 'fikar-jwt-secret', variable: 'JWT_SECRET'),
                    string(credentialsId: 'fikar-admin-name', variable: 'ADMIN_NAME'),
                    string(credentialsId: 'fikar-admin-phone', variable: 'ADMIN_PHONE'),
                    string(credentialsId: 'fikar-admin-password', variable: 'ADMIN_PASSWORD')
                ]) {
                    sh '''
                        set +x
                        umask 077
                        printf '%s\\n' \
                          "MYSQL_ROOT_PASSWORD=$MYSQL_ROOT_PASSWORD" \
                          "MYSQL_PASSWORD=$MYSQL_PASSWORD" \
                          "JWT_SECRET=$JWT_SECRET" \
                          "ADMIN_NAME=$ADMIN_NAME" \
                          "ADMIN_PHONE=$ADMIN_PHONE" \
                          "ADMIN_PASSWORD=$ADMIN_PASSWORD" > .env
                    '''
                }
            }
        }

        stage('Build and Deploy with Docker') {
            steps {
                sh 'docker-compose -p fikar-plus-doctor up -d --build'
            }
        }

        stage('Verify Deployment') {
            steps {
                sh 'docker-compose -p fikar-plus-doctor ps'
                sh '''
                    docker-compose -p fikar-plus-doctor exec -T app node -e "fetch('http://127.0.0.1:8080/api/health').then(r => { console.log('Health HTTP:', r.status); process.exit(r.ok ? 0 : 1); }).catch(e => { console.error(e); process.exit(1); })"
                '''
            }
        }
    }

    post {
        always {
            echo 'Fikar Plus deployment pipeline finished.'
        }
    }
}
